/* History: what the database (data/saarthi.db) holds, for the person logged in.
 * Controller: everything from all three tables (citizen, controller, police) with response times.
 * Citizen: their trips, the advisories they got and their reports. Police: their tasks, requests and reports.
 * Each table downloads as CSV. Needs the local server (python tools/serve.py): the database lives there. */
(function () {
  'use strict';
  const HUB = window.SAARTHI_HUB, SH = window.SAARTHI_SHELL, esc = SH.esc;
  const me = HUB.session();
  const $ = s => document.querySelector(s);
  const when = at => (at ? new Date(at).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }) : '—');
  const after = (a, b) => { if (!a || !b) return '—'; const s = Math.round((b - a) / 1000); return s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${(s / 3600).toFixed(1)} h`; };
  const avg = l => { const v = l.filter(x => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
  const secs = (a, b) => (a && b ? (b - a) / 1000 : null);
  const dur = s => (s == null ? '—' : s < 60 ? `${Math.round(s)} s` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`);
  const KIND = { crash: 'Crash', breakdown: 'Breakdown', parking: 'Illegal parking', waterlogging: 'Waterlogging', signal: 'Signal not working', pothole: 'Pothole', jam: 'Heavy jam', other: 'Other', backup: 'Backup needed', tow: 'Tow truck needed' };
  const ST = { sent: 'Waiting', accepted: 'On the way', arrived: 'On scene', cleared: 'Cleared', declined: 'Declined' };

  // a table: { title, cols: [[label, fn(row) -> text]], rows }
  function table(t) {
    if (!t.rows.length) return `<div class="panel hist-empty">${esc(t.empty || 'Nothing recorded yet.')}</div>`;
    return `<div class="hist-tools"><span class="muted2">${t.rows.length} record${t.rows.length === 1 ? '' : 's'}${t.note ? ' · ' + esc(t.note) : ''}</span><button class="btn btn-sm btn-ghost" data-csv="${esc(t.key)}">Download CSV</button></div>
      <div class="panel flush hist-scroll"><table class="hist-t"><thead><tr>${t.cols.map(c => `<th>${esc(c[0])}</th>`).join('')}</tr></thead>
      <tbody>${t.rows.map(r => `<tr>${t.cols.map(c => `<td>${esc(c[1](r))}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  }
  function csv(t) {
    const q = v => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
    const text = [t.cols.map(c => q(c[0])).join(',')].concat(t.rows.map(r => t.cols.map(c => q(c[1](r))).join(','))).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
    a.download = `saarthi-${t.key}-${new Date().toISOString().slice(0, 10)}.csv`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  function views(d) {
    if (d.role === 'controller') {
      const tasks = d.tasks, reps = d.reports;
      const stat = (label, v, sub) => `<div class="bcard"><div class="big neutral" style="font-size:30px">${esc(v)}</div><h3>${esc(label)}</h3><div class="vs"><span>${esc(sub || '')}</span></div></div>`;
      const overview = `<div class="bench-cards hist-cards">
          ${stat('Advisories sent', d.advisories.length, `${d.advisories.reduce((s, a) => s + a.reached, 0)} app pushes · ${d.advisories.reduce((s, a) => s + a.rerouted, 0)} took the way round`)}
          ${stat('Reports from the road', reps.length, `${reps.filter(r => r.role === 'citizen').length} citizens · ${reps.filter(r => r.role === 'police').length} officers`)}
          ${stat('First reply to a report', dur(avg(reps.map(r => secs(r.at, r.firstReply)))), 'average, report → control room')}
          ${stat('Officer accepts a task', dur(avg(tasks.map(t => secs(t.at, t.accepted)))), `average of ${tasks.length} task${tasks.length === 1 ? '' : 's'}`)}
          ${stat('Task sent → cleared', dur(avg(tasks.map(t => secs(t.at, t.cleared)))), `${tasks.filter(t => t.cleared).length} cleared`)}
        </div>
        <div class="panel hist-tables"><h4>The database</h4><p class="muted2">One SQLite file, three tables, one per role. Each row is one thing someone did; rows are linked by the advisory, task, report or request they are about.</p>
        <table class="hist-t"><thead><tr><th>Table</th><th>Holds</th><th class="num">Rows</th></tr></thead><tbody>
          <tr><td><b>citizen</b></td><td>logins, trips (started, way round, arrived), advisories received and what each person chose, reports from the road</td><td class="num">${d.tables.citizen}</td></tr>
          <tr><td><b>controller</b></td><td>logins, advisories sent and cleared, tasks dispatched, replies to reports, signal requests answered, every line of the action log</td><td class="num">${d.tables.controller}</td></tr>
          <tr><td><b>police</b></td><td>logins, each step of every task (accepted, on scene, cleared), requests for a green, reports from the spot</td><td class="num">${d.tables.police}</td></tr>
        </tbody></table><p class="muted2" style="margin-top:8px">File: <code>${esc(d.file)}</code></p></div>`;
      return [
        { key: 'overview', label: 'Overview', html: overview },
        { key: 'advisories', label: 'Advisories', rows: d.advisories, cols: [['Sent', r => when(r.at)], ['By', r => r.by], ['Advisory', r => r.title], ['Roads', r => r.where], ['From a report by', r => r.fromReport || '—'], ['App users at that location', r => r.reached], ['Opened', r => r.opened], ['Took the way round', r => r.rerouted], ['Police of the area', r => r.officers.join(', ') || '—'], ['Cleared', r => when(r.cleared)], ['Who', r => r.people.map(p => `${p.name} (${p.where === 'nearby' ? 'nearby, ' : ''}${p.choice === 'reroute' ? 'way round' : p.choice === 'continue' ? 'kept route' : p.opened ? 'opened' : 'delivered'})`).join('; ')]] },
        { key: 'reports', label: 'Reports', rows: reps, cols: [['Reported', r => when(r.at)], ['From', r => `${r.from} (${r.role})`], ['Problem', r => KIND[r.kind] || r.kind], ['Where', r => r.where], ['Details', r => r.note || ''], ['First reply after', r => after(r.at, r.firstReply)], ['Officer sent', r => r.officer || '—'], ['Cleared after', r => after(r.at, r.cleared)], ['Latest update', r => r.lastUpdate || 'not looked at yet']] },
        { key: 'tasks', label: 'Police tasks', rows: tasks, cols: [['Sent', r => when(r.at)], ['By', r => r.by], ['Officer', r => r.officer], ['Task', r => r.title], ['Where', r => r.where], ['From', r => r.source], ['Accepted after', r => after(r.at, r.accepted)], ['On scene after', r => after(r.at, r.arrived)], ['Cleared after', r => after(r.at, r.cleared)], ['Status', r => ST[r.status] || r.status], ['Officer\'s note', r => r.note]] },
        { key: 'signals', label: 'Signal requests', rows: d.signals, cols: [['Asked', r => when(r.at)], ['Officer', r => r.officer], ['Signal', r => r.junction], ['Green for', r => r.approach], ['Minutes', r => r.mins], ['Why', r => r.reason], ['Answer', r => r.answer], ['Answered after', r => after(r.at, r.answeredAt)], ['By', r => r.by || '—']] },
        { key: 'actions', label: 'Action log', rows: d.actions, cols: [['Time', r => when(r.at)], ['On duty', r => r.who], ['Area', r => r.area], ['About', r => r.about], ['SAARTHI suggested', r => r.suggested], ['Controller chose', r => r.chose], ['Response (s)', r => (r.resp == null ? '' : r.resp)]] },
        { key: 'logins', label: 'Logins', rows: d.logins, cols: [['Time', r => when(r.at)], ['Name', r => r.name], ['Role', r => SH.ROLE[r.role] || r.role], ['Area', r => SH.AREA(r.area)]] },
      ];
    }
    if (d.role === 'citizen') return [
      { key: 'trips', label: 'My trips', rows: d.trips, cols: [['Started', r => when(r.at)], ['From', r => r.from], ['To', r => r.to], ['Distance', r => `${r.km} km`], ['Took a way round', r => (r.rerouted ? 'yes' : 'no')], ['Ended', r => (r.ended ? `${r.status}, ${when(r.ended)}` : 'under way')]] },
      { key: 'advisories', label: 'Advisories I got', rows: d.advisories, cols: [['Received', r => when(r.at)], ['Advisory', r => r.title], ['Roads', r => r.where || ''], ['Opened', r => (r.opened ? 'yes' : 'no')], ['My choice', r => (r.choice === 'reroute' ? 'took the way round' : r.choice === 'continue' ? 'kept my route' : '—')]] },
      { key: 'reports', label: 'My reports', rows: d.reports, cols: [['Reported', r => when(r.at)], ['Problem', r => KIND[r.kind] || r.kind], ['Where', r => r.where], ['Details', r => r.note || ''], ['Updates', r => (r.updates.length ? r.updates.map(u => `${new Date(u.at).toTimeString().slice(0, 5)} ${u.text}`).join(' | ') : 'waiting for the control room')]] },
    ];
    return [
      { key: 'tasks', label: 'My tasks', rows: d.tasks, cols: [['Received', r => when(r.at)], ['From', r => r.by], ['Task', r => r.title], ['Where', r => r.where], ['Accepted after', r => after(r.at, r.accepted)], ['On scene after', r => after(r.at, r.arrived)], ['Cleared after', r => after(r.at, r.cleared)], ['Status', r => ST[r.status] || r.status], ['My note', r => r.note]] },
      { key: 'signals', label: 'Signal requests', rows: d.signals, cols: [['Asked', r => when(r.at)], ['Signal', r => r.junction], ['Green for', r => r.approach], ['Minutes', r => r.mins], ['Why', r => r.reason], ['Answer', r => r.answer], ['By', r => r.by || '—']] },
      { key: 'reports', label: 'My reports', rows: d.reports, cols: [['Reported', r => when(r.at)], ['Problem', r => KIND[r.kind] || r.kind], ['Where', r => r.where], ['Details', r => r.note || '']] },
    ];
  }

  let tabs = [], cur = null;
  function show(key) {
    cur = tabs.find(t => t.key === key) || tabs[0];
    $('#h-tabs').innerHTML = tabs.map(t => `<button data-k="${t.key}" class="${t === cur ? 'on' : ''}">${esc(t.label)}${t.rows ? ` <span class="qn">${t.rows.length || ''}</span>` : ''}</button>`).join('');
    $('#h-body').innerHTML = cur.html || table(cur);
  }
  $('#h-tabs').addEventListener('click', e => { const b = e.target.closest('button[data-k]'); if (b) show(b.dataset.k); });
  $('#h-body').addEventListener('click', e => { const b = e.target.closest('button[data-csv]'); if (b && cur.rows) csv(cur); });

  $('#h-title').textContent = me.role === 'controller' ? 'Control room history' : me.role === 'citizen' ? `${me.name}: my history` : `${me.name}: duty history`;
  $('#h-sub').textContent = me.role === 'controller' ? 'Everything saved in the SAARTHI database: all three tables, with response times.' : 'Saved in the SAARTHI database. Only your own records are shown.';

  async function load() {
    if (!/^https?:$/.test(location.protocol)) {
      $('#h-body').innerHTML = '<div class="panel hist-empty">The database lives in the local server. Start it with <code>python tools/serve.py</code> and open <b>http://localhost:8765</b>.</div>';
      return;
    }
    try {
      const r = await fetch(`api/history?role=${encodeURIComponent(me.role)}&name=${encodeURIComponent(me.name)}`, { cache: 'no-store' });
      if (!r.ok) throw new Error(await r.text());
      const d = await r.json();
      $('#h-db').innerHTML = `<span class="hub-status">Database: ${d.tables.citizen + d.tables.controller + d.tables.police} records</span>`;
      const keep = cur && cur.key;
      tabs = views(d);
      show(keep);
    } catch (e) {
      $('#h-body').innerHTML = `<div class="panel hist-empty">Could not read the database: ${esc(e.message)}</div>`;
    }
  }
  load();
  setInterval(() => { if (!document.hidden) load(); }, 10000); // fresh records every 10 s
})();
