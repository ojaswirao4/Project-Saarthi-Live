"""SAARTHI database: one SQLite file (data/saarthi.db), three tables, one per role.

  citizen     what citizens did: logged in, trips, advisories received (and what they chose), reports
  controller  what the control room did: logged in, advisories sent and cleared, tasks dispatched,
              signal requests answered, replies to reports, every line of the action log
  police      what officers did: logged in, each step of a task, signal requests, reports from the road

Every row is one event: when, who, which area, what kind, a reference shared across the tables
(advisory / task / report / request / trip id) so they can be joined, a status, a one-line summary,
and the full message as JSON. The server writes every message the apps send (tools/serve.py); the
History page reads it back. Uses Python's built-in sqlite3, so nothing to install.
"""
import json
import os
import sqlite3
import threading
import time

ROLES = ['citizen', 'controller', 'police']
STORE = {'login', 'trip', 'receipt', 'report', 'report-update', 'advisory', 'advisory-clear', 'task', 'task-status',
         'signal-request', 'signal-reply', 'action', 'reset', 'plan-notice', 'notice-receipt'}
# messages an app opened later needs (the same list as js/hub.js)
REPLAY = {'advisory', 'advisory-clear', 'report', 'report-update', 'task', 'task-status', 'receipt', 'signal-request', 'signal-reply', 'notice', 'plan-notice', 'notice-receipt'}
WHERE = {'on-road': 'on the road', 'approaching': 'about to enter', 'nearby': 'within 500 m', 'police': 'officer of the area'}


def now_ms():
    return int(time.time() * 1000)


def _row(m):
    """What one message means, as a row."""
    t = m.get('type')
    ref = m.get('advId') or m.get('taskId') or m.get('reportId') or m.get('reqId') or m.get('tripId')
    status, summary = None, ''
    if t == 'login':
        summary = f"{m.get('name')} logged in as {m.get('role')}"
    elif t == 'trip':
        status = m.get('status'); summary = f"Trip {m.get('status')}: {m.get('fromName')} → {m.get('toName')}"
    elif t == 'receipt':
        status = m.get('choice') or ('opened' if m.get('seen') else 'delivered')
        summary = f"Advisory {status} ({WHERE.get(m.get('where'), m.get('where'))})"
    elif t == 'report':
        status = 'new'; summary = f"Report: {m.get('kind')} at {m.get('where')}" + (f" — {m['note']}" if m.get('note') else '')
    elif t == 'report-update':
        summary = m.get('text')
    elif t == 'advisory':
        status = 'sent'; summary = f"Advisory sent: {m.get('title')}" + (f" (from {m['reportBy']}'s report)" if m.get('reportBy') else '')
    elif t == 'advisory-clear':
        status = 'cleared'; summary = m.get('text')
    elif t == 'task':
        status = 'sent'; summary = f"Task for {m.get('toName')}: {m.get('title')} at {m.get('where')}"
    elif t == 'task-status':
        status = m.get('status'); summary = f"Task {m.get('status')}" + (f": {m['note']}" if m.get('note') else '')
    elif t == 'signal-request':
        status = 'asked'; summary = f"Green for {m.get('approach')} at {m.get('jName')}, {m.get('mins')} min ({m.get('reason')})"
    elif t == 'signal-reply':
        status = 'approved' if m.get('ok') else 'declined'; summary = m.get('text')
    elif t == 'action':
        status = m.get('chose'); summary = f"{m.get('about')}: {m.get('chose')}"
    elif t == 'plan-notice':
        status = m.get('stage'); summary = f"Public notice ({m.get('daysBefore')} days before): {m.get('title')}" if m.get('stage') != 'cancelled' else m.get('title')
    elif t == 'notice-receipt':
        status = 'opened' if m.get('seen') else 'delivered'; summary = f"Planned-closure notice {status}"
    elif t == 'reset':
        summary = 'Demo data reset'
    return {'id': m.get('id'), 'at': m.get('at') or now_ms(), 'user_id': m.get('from'), 'user_name': m.get('name'), 'area': m.get('area'),
            'kind': t, 'ref': ref, 'status': status, 'summary': summary, 'data': json.dumps(m, ensure_ascii=False)}


def _by(items, key):
    out = {}
    for x in items:
        out.setdefault(x.get(key), []).append(x)
    return out


class Database:
    def __init__(self, root):
        d = os.path.join(root, 'data')
        os.makedirs(d, exist_ok=True)
        self.file = os.path.join(d, 'saarthi.db')
        self.lock = threading.Lock()  # one connection, shared by the server's threads
        self.db = sqlite3.connect(self.file, check_same_thread=False, isolation_level=None)
        self.db.execute('PRAGMA journal_mode = WAL;')
        for t in ROLES:
            self.db.executescript(f"""
              CREATE TABLE IF NOT EXISTS {t} (
                id        TEXT PRIMARY KEY,   -- message id
                at        INTEGER NOT NULL,   -- ms since 1970
                user_id   TEXT,               -- the login session
                user_name TEXT,
                area      TEXT,
                kind      TEXT NOT NULL,      -- login, trip, receipt, report, advisory, task, task-status, action ...
                ref       TEXT,               -- advisory / task / report / request / trip id, shared across the tables
                status    TEXT,
                summary   TEXT,
                data      TEXT                -- the full message, JSON
              );
              CREATE INDEX IF NOT EXISTS {t}_kind ON {t}(kind, at);
              CREATE INDEX IF NOT EXISTS {t}_ref  ON {t}(ref);
              CREATE INDEX IF NOT EXISTS {t}_user ON {t}(user_name, at);""")

    def record(self, m):
        if not isinstance(m, dict) or not m.get('id') or m.get('type') not in STORE:
            return
        t = m.get('role') if m.get('role') in ROLES else 'controller'  # the login page's reset has no role
        r = _row(m)
        try:
            with self.lock:
                self.db.execute(f"""INSERT OR IGNORE INTO {t} (id, at, user_id, user_name, area, kind, ref, status, summary, data)
                  VALUES (:id, :at, :user_id, :user_name, :area, :kind, :ref, :status, :summary, :data)""", r)
        except sqlite3.Error as e:
            print('db:', e)

    def _q(self, sql, *p):
        with self.lock:
            return self.db.execute(sql, p).fetchall()

    def journal(self):
        """The messages to replay to an app that opens now: the last 12 h, after the last reset."""
        last_reset = max([0] + [(self._q(f"SELECT MAX(at) FROM {t} WHERE kind = 'reset'")[0][0] or 0) for t in ROLES])
        since = max(now_ms() - 12 * 3600 * 1000, last_reset)
        out = []
        for t in ROLES:
            for (data,) in self._q(f'SELECT data FROM {t} WHERE at > ? ORDER BY at', since):
                m = json.loads(data)
                if m.get('type') in REPLAY:
                    out.append(m)
        return sorted(out, key=lambda m: m.get('at') or 0)

    def _msgs(self, t, kind, where='', *p):
        return [json.loads(d) for (d,) in self._q(f'SELECT data FROM {t} WHERE kind = ? {where} ORDER BY at DESC LIMIT 500', kind, *p)]

    def history(self, role, name):
        """History for one role. The controller sees all three tables; a citizen or an officer sees their own rows."""
        counts = {t: self._q(f'SELECT COUNT(*) FROM {t}')[0][0] for t in ROLES}
        out = {'role': role, 'name': name, 'file': self.file, 'tables': counts}
        statuses = _by(self._msgs('police', 'task-status'), 'taskId')

        def timeline(task_id):
            ev = sorted(statuses.get(task_id, []), key=lambda e: e.get('at') or 0)
            at = lambda s: next((e.get('at') for e in ev if e.get('status') == s), None)
            last = ev[-1] if ev else None
            return {'accepted': at('accepted'), 'arrived': at('arrived'), 'cleared': at('cleared'), 'declined': at('declined'),
                    'status': last.get('status') if last else 'sent', 'note': next((e.get('note') for e in ev if e.get('note')), '')}

        def answer(r):
            return ('approved' if r.get('ok') else 'declined') if r else 'no answer'

        if role == 'controller':
            pol_rec = _by(self._msgs('police', 'receipt'), 'advId')
            receipts = _by(self._msgs('citizen', 'receipt'), 'advId')
            clears = {m.get('advId'): m for m in self._msgs('controller', 'advisory-clear')}
            advisories = []
            for a in self._msgs('controller', 'advisory'):
                people = []
                for lst in _by(receipts.get(a.get('advId'), []), 'from').values():
                    people.append({'name': lst[0].get('name'), 'where': next((x.get('where') for x in lst if x.get('where')), None),
                                   'opened': any(x.get('seen') for x in lst), 'choice': next((x.get('choice') for x in lst if x.get('choice')), None)})
                c = clears.get(a.get('advId'))
                advisories.append({'at': a.get('at'), 'by': a.get('name'), 'area': a.get('area'), 'title': a.get('title'), 'where': a.get('where'),
                                   'kind': a.get('kind'), 'cleared': c.get('at') if c else None, 'fromReport': a.get('reportBy'),
                                   'officers': list(dict.fromkeys(x.get('name') for x in pol_rec.get(a.get('advId'), []))),
                                   'reached': len(people), 'opened': sum(1 for p in people if p['opened']),
                                   'rerouted': sum(1 for p in people if p['choice'] == 'reroute'), 'people': people})
            out['advisories'] = advisories
            tasks = self._msgs('controller', 'task')
            task_by_report = {t.get('reportId'): t for t in tasks if t.get('reportId')}
            updates = _by(self._msgs('controller', 'report-update'), 'reportId')
            reports = sorted(self._msgs('citizen', 'report') + self._msgs('police', 'report'), key=lambda r: -(r.get('at') or 0))
            out['reports'] = []
            for r in reports:
                t = task_by_report.get(r.get('reportId'))
                tl = timeline(t.get('taskId')) if t else None
                u = sorted(updates.get(r.get('reportId'), []), key=lambda x: x.get('at') or 0)
                out['reports'].append({'at': r.get('at'), 'from': r.get('name'), 'role': r.get('role'), 'area': r.get('area'), 'kind': r.get('kind'),
                                       'where': r.get('where'), 'note': r.get('note'), 'firstReply': u[0].get('at') if u else None,
                                       'lastUpdate': u[-1].get('text') if u else None, 'officer': t.get('toName') if t else None,
                                       'cleared': tl['cleared'] if tl else None})
            out['tasks'] = [{'at': t.get('at'), 'by': t.get('name'), 'officer': t.get('toName'), 'title': t.get('title'), 'where': t.get('where'),
                             'area': t.get('area'), 'source': 'report' if t.get('reportId') else 'incident' if t.get('incId') is not None else 'junction',
                             **timeline(t.get('taskId'))} for t in tasks]
            replies = {m.get('reqId'): m for m in self._msgs('controller', 'signal-reply')}
            out['signals'] = [{'at': q.get('at'), 'officer': q.get('name'), 'junction': q.get('jName'), 'approach': q.get('approach'), 'mins': q.get('mins'),
                               'reason': q.get('reason'), 'answer': answer(replies.get(q.get('reqId'))),
                               'answeredAt': (replies.get(q.get('reqId')) or {}).get('at'), 'by': (replies.get(q.get('reqId')) or {}).get('name')}
                              for q in self._msgs('police', 'signal-request')]
            out['actions'] = [{'at': a.get('at'), 'clock': a.get('clock'), 'who': a.get('who'), 'area': a.get('area'), 'about': a.get('about'),
                               'suggested': a.get('suggested'), 'chose': a.get('chose'), 'resp': a.get('resp')} for a in self._msgs('controller', 'action')]
            logins = sorted([l for t in ROLES for l in self._msgs(t, 'login')], key=lambda l: -(l.get('at') or 0))
            out['logins'] = [{'at': l.get('at'), 'name': l.get('name'), 'role': l.get('role'), 'area': l.get('area')} for l in logins]
        elif role == 'citizen':
            advs = {a.get('advId'): a for a in self._msgs('controller', 'advisory')}
            mine = self._msgs('citizen', 'receipt', 'AND user_name = ?', name)
            out['advisories'] = []
            for adv_id, lst in _by(mine, 'advId').items():
                a = advs.get(adv_id, {})
                out['advisories'].append({'at': min(x.get('at') or 0 for x in lst), 'title': a.get('title') or '(advisory)', 'where': a.get('where'),
                                          'opened': any(x.get('seen') for x in lst), 'choice': next((x.get('choice') for x in lst if x.get('choice')), None)})
            updates = _by(self._msgs('controller', 'report-update'), 'reportId')
            out['reports'] = [{'at': r.get('at'), 'kind': r.get('kind'), 'where': r.get('where'), 'note': r.get('note'),
                               'updates': [{'at': u.get('at'), 'text': u.get('text')} for u in sorted(updates.get(r.get('reportId'), []), key=lambda u: u.get('at') or 0)]}
                              for r in self._msgs('citizen', 'report', 'AND user_name = ?', name)]
            out['trips'] = []
            for lst in _by(self._msgs('citizen', 'trip', 'AND user_name = ?', name), 'tripId').values():
                lst.sort(key=lambda x: x.get('at') or 0)
                s, e = lst[0], lst[-1]
                out['trips'].append({'at': s.get('at'), 'from': s.get('fromName'), 'to': s.get('toName'), 'km': s.get('km'), 'status': e.get('status'),
                                     'ended': e.get('at') if e.get('status') != 'started' else None, 'rerouted': any(x.get('status') == 'rerouted' for x in lst)})
        elif role == 'police':
            tasks = [t for t in self._msgs('controller', 'task') if t.get('toName') == name]
            out['tasks'] = [{'at': t.get('at'), 'by': t.get('name'), 'title': t.get('title'), 'where': t.get('where'), 'area': t.get('area'), **timeline(t.get('taskId'))} for t in tasks]
            replies = {m.get('reqId'): m for m in self._msgs('controller', 'signal-reply')}
            out['signals'] = [{'at': q.get('at'), 'junction': q.get('jName'), 'approach': q.get('approach'), 'mins': q.get('mins'), 'reason': q.get('reason'),
                               'answer': answer(replies.get(q.get('reqId'))), 'by': (replies.get(q.get('reqId')) or {}).get('name')}
                              for q in self._msgs('police', 'signal-request', 'AND user_name = ?', name)]
            out['reports'] = [{'at': r.get('at'), 'kind': r.get('kind'), 'where': r.get('where'), 'note': r.get('note')}
                              for r in self._msgs('police', 'report', 'AND user_name = ?', name)]
        return out


def open_db(root):
    return Database(root)
