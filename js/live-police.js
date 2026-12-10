/* SAARTHI Live: the traffic police officer's app.
 *
 * The officer's real position (GPS), or a demo position (tap the map). Tasks from the control room arrive as a
 * notification: accept, and the route to the spot comes from Google in live traffic; with demo drive the officer rides
 * it at the live traffic speed. On scene, mark it cleared. Report from the spot (the road comes from Google), and see
 * every advisory and planned closure of the area. The control room sees the officer on its map and each step. */
(function () {
  'use strict';
  const HUB = window.SAARTHI_HUB, SH = window.SAARTHI_SHELL, G = window.SAARTHI_GMAPS, SG = window.SAARTHI_SIGNALS;
  const me = HUB.session(), A = G.AREAS[me.area] || G.AREAS.fco;
  const $ = s => document.querySelector(s), esc = SH.esc;
  const KINDS = [['info', '📣', 'Info for control room'], ['crash', '💥', 'Crash'], ['tow', '🚛', 'Tow truck needed'], ['backup', '🚓', 'Need backup'], ['signal', '🔴', 'Signal fault'], ['parking', '🅿️', 'Illegal parking'], ['waterlogging', '🌊', 'Waterlogging']];

  const src = { mode: 'demo', gps: null, note: 'Looking for your GPS position…' };
  let spot = { lat: A.c.lat + 0.0012, lng: A.c.lng - 0.0015 };  // demo position (tap the map to move it)
  const ride = { rt: null, d: 0, v: 0, mul: 1, task: null };
  const tasks = new Map(), advs = new Map(), notices = new Map(), myReports = new Map();
  let tab = 'tasks', unreadT = 0, unreadA = 0, unreadS = 0, report = { kind: 'info' }, here = null;
  const sigReqs = new Map(); // reqId -> { msg, reply }
  let askFor = null, sigFocus = null; // the signal whose green-request form is open; the one tapped on the map

  $('#o-av').textContent = me.name.replace(/^(Const\.|SI|HC|ASI|Insp\.)\s*/, '').split(' ').map(w => w[0]).join('').slice(0, 2);
  $('#o-name').textContent = me.name;
  setInterval(() => { $('#p-time').textContent = new Date().toTimeString().slice(0, 5); }, 1000);

  const pos = () => (ride.rt && src.mode === 'demo' ? G.at(ride.rt, ride.d) : src.mode === 'gps' && src.gps ? src.gps : spot);

  // ------------------------------------------------------------------ map
  let map = null, gm = null, follow = true;
  const shp = { me: null, ride: null, task: null, closures: new Map(), sigs: new Map() };
  G.map($('#o-map'), A.c, 15, { noZoom: true }).then(m => {
    map = m; gm = window.google.maps;
    map.addListener('dragstart', () => { follow = false; });
    map.addListener('click', e => {
      if (src.mode !== 'demo' || ride.rt) return;
      spot = { lat: e.latLng.lat(), lng: e.latLng.lng() }; roadAt = 0; whereAmI(); draw(); render();
    });
    draw();
  }).catch(() => {});
  $('#z-in').addEventListener('click', () => map && map.setZoom(map.getZoom() + 1));
  $('#z-out').addEventListener('click', () => map && map.setZoom(map.getZoom() - 1));
  $('#z-me').addEventListener('click', () => { follow = true; if (map) map.panTo(pos()); });
  // Demo drive, shown smoothly (as in the citizen app): the car moves every frame, the line keeps only what is left
  let stepAt = performance.now(), meHead = null, meKind = null, rideAt = 0;
  const demoRide = () => !!(ride.rt && src.mode === 'demo');
  const shownD = () => Math.min(ride.rt.total, ride.d + (ride.v || 0) * ride.mul * Math.min(1.2, (performance.now() - stepAt) / 1000));
  function placeMe(p) {
    shp.me.setPosition(p);
    const kind = ride.rt ? 'car' : 'dot', h = Math.round(p.heading || 0);
    if (kind !== meKind || meHead == null || Math.abs(h - meHead) > 3) { meKind = kind; meHead = h; shp.me.setIcon(G.icon(window.google, kind, '#1e3a8a', h)); }
  }
  let panAt = 0;
  (function frame() {
    requestAnimationFrame(frame);
    if (!map || !shp.me || !demoRide()) return;
    const d = shownD(), p = G.at(ride.rt, d), now = performance.now();
    placeMe(p);
    if (shp.ride && now - rideAt > 80) { rideAt = now; shp.ride.setPath(G.ahead(ride.rt, d)); }
    if (follow && now - panAt > 1000) { panAt = now; map.panTo(p); } // Google glides the map along behind the car
  })();
  function draw() {
    if (!map) return;
    const t = current(), p = demoRide() ? G.at(ride.rt, shownD()) : pos();
    if (!shp.me) shp.me = new gm.Marker({ map, zIndex: 50, clickable: false, optimized: false }); // drawn at once on every move
    placeMe(p);
    const path = ride.rt ? G.ahead(ride.rt, demoRide() ? shownD() : ride.d || 0) : null;
    if (path && !shp.ride) shp.ride = new gm.Polyline({ map, path, strokeColor: '#1e3a8a', strokeOpacity: 0.8, strokeWeight: 6, clickable: false });
    if (shp.ride) { if (path) { shp.ride.setPath(path); shp.ride.setMap(map); } else shp.ride.setMap(null); }
    if (!shp.task) shp.task = new gm.Marker({ map, zIndex: 40, clickable: false });
    shp.task.setVisible(!!t && t.msg.lat != null);
    if (t && t.msg.lat != null) { shp.task.setPosition({ lat: t.msg.lat, lng: t.msg.lng }); shp.task.setIcon(G.icon(window.google, 'flag', '#d03b3b')); }
    if (!shp.rep) shp.rep = new gm.Marker({ map, zIndex: 45, clickable: false });
    shp.rep.setVisible(tab === 'report' && !!report.at);
    if (report.at) { shp.rep.setPosition(report.at); shp.rep.setIcon(G.icon(window.google, 'flag', '#ea580c')); }
    for (const [id, a] of advs) {
      let l = shp.closures.get(id);
      if (a.cleared || !(a.msg.path || []).length) { if (l) { l.setMap(null); shp.closures.delete(id); } continue; }
      if (!l) shp.closures.set(id, G.closedLine(gm, map, a.msg.path, { info: a.msg.info, w: 8 }));
    }
    drawSignals();
    if (follow && ride.rt && !demoRide()) map.panTo(p);
  }
  function drawSignals() { // the area's signals (OpenStreetMap + the survey); tap one to open it in the Signals tab
    if (!map) return;
    const live = new Set();
    for (const s of SG.list(me.area)) {
      live.add(s.id);
      let mk = shp.sigs.get(s.id);
      if (!mk) { mk = new gm.Marker({ map, zIndex: 30 }); mk.addListener('click', () => { askFor = null; sigFocus = mk.sid; show('signal'); }); shp.sigs.set(s.id, mk); }
      mk.sid = s.id; mk.setPosition(s); mk.setIcon(SG.icon(window.google, s)); mk.setTitle(`${s.name} · ${SG.label(s)}`);
    }
    for (const [k, mk] of shp.sigs) if (!live.has(k)) { mk.setMap(null); shp.sigs.delete(k); }
  }
  SG.onChange(() => { drawSignals(); if (tab === 'signal') render(); });

  G.gps(p => {
    const first = !src.gps; src.gps = p; src.note = `GPS ±${Math.round(p.acc)} m`;
    if (first) {
      const far = G.dist(p, A.c) > 40000;
      if (!far) { src.mode = 'gps'; if (map) map.panTo(p); } else src.note = `Your GPS is ${Math.round(G.dist(p, A.c) / 1000)} km from ${A.short}: demo position used`;
    }
    arrivedCheck(); whereAmI(); draw(); if (first) render();
  }, err => { src.note = err; render(); });
  let roadAt = 0;
  function whereAmI() {
    if (Date.now() - roadAt < 8000) return; roadAt = Date.now();
    G.road(pos()).then(r => {
      here = r; header();
      if (tab === 'tasks') render();
      else if (tab === 'report') { // only the Where box, and only if the officer has not changed it (no redraw while typing)
        const w = $('#r-where');
        if (!w) render(); else if (report.where == null) w.value = G.roadName(here) + (here.road && here.area ? `, ${here.area}` : '');
      }
    });
  }

  // ------------------------------------------------------------------ tasks
  const current = () => [...tasks.values()].filter(t => !['cleared', 'declined'].includes(t.status)).sort((a, b) => a.msg.at - b.msg.at)[0] || null;
  function setStatus(t, status, note) {
    t.status = status;
    HUB.send('task-status', { taskId: t.msg.taskId, status, note: note || '' });
    if (status === 'accepted') goTo(t);
    if (status !== 'accepted') { ride.rt = null; ride.task = null; }
    draw(); render();
  }
  async function goTo(t) { // the route to the spot in live traffic
    if (t.msg.lat == null) return;
    try {
      const rs = await G.routes(pos(), { lat: t.msg.lat, lng: t.msg.lng });
      if (current() !== t || t.status !== 'accepted' || !rs[0]) return;
      ride.rt = rs[0]; ride.d = 0; ride.task = t; follow = true;
      HUB.send('task-status', { taskId: t.msg.taskId, status: 'accepted', note: `On the way: ${G.mins(rs[0].duration)} in traffic (${G.km(rs[0].total)})` });
    } catch (e) { /* no route: the officer goes anyway */ }
    draw(); render();
  }
  function arrivedCheck() {
    const t = current();
    if (!t || t.status !== 'accepted' || t.msg.lat == null) return;
    if (G.dist(pos(), { lat: t.msg.lat, lng: t.msg.lng }) < 40) {
      if (src.mode === 'demo' && ride.rt) { const p = G.at(ride.rt, ride.rt.total); spot = { lat: p.lat, lng: p.lng }; }
      setStatus(t, 'arrived');
      SH.notify({ app: 'SAARTHI', title: 'On scene', body: 'The control room sees you have arrived.', kind: 'ok', ms: 5000, sound: false });
    }
  }
  let last = performance.now();
  setInterval(() => {
    const now = performance.now(), dt = Math.min(2, (now - last) / 1000); last = now;
    if (ride.rt && src.mode === 'demo') {
      const s = G.stretchAt(ride.rt, ride.d); ride.v = s.ms;
      ride.d = Math.min(ride.rt.total, ride.d + s.ms * dt * ride.mul); stepAt = performance.now();
      if (ride.d >= ride.rt.total - 5) { const t = ride.task; const p = G.at(ride.rt, ride.rt.total); spot = { lat: p.lat, lng: p.lng }; ride.rt = null; if (t && t.status === 'accepted') setStatus(t, 'arrived'); }
      whereAmI(); draw(); tick();
    }
  }, 1000);

  HUB.on('task', m => {
    if (m.to !== me.id || tasks.has(m.taskId)) return;
    tasks.set(m.taskId, { msg: m, status: 'sent' });
    unreadT++; badges();
    SH.notify({ app: 'SAARTHI · Control room', title: `New task: ${m.title}`, body: `${m.where}${m.note ? ' · ' + m.note : ''}`, kind: 'crit', ms: 20000,
      actions: [{ label: 'Accept', fn: () => { const t = tasks.get(m.taskId); if (t.status === 'sent') setStatus(t, 'accepted'); show('tasks'); } }, { label: 'View', fn: () => show('tasks') }] });
    draw(); render();
  });
  const done = new Map(HUB.history('task-status').map(m => [m.taskId, m.status]));
  for (const m of HUB.history('task')) if (m.to === me.id) tasks.set(m.taskId, { msg: m, status: done.get(m.taskId) || 'sent' });

  // ------------------------------------------------------------------ advisories and planned closures of the area
  function advIn(m, live) {
    if (m.area !== me.area || advs.has(m.advId)) return;
    advs.set(m.advId, { msg: m, cleared: false });
    if (live) {
      HUB.send('receipt', { advId: m.advId, where: 'police' });
      unreadA++; badges();
      SH.notify({ app: 'SAARTHI · Control room', title: m.title, body: m.body, kind: 'warn', ms: 10000, onOpen: () => show('alerts') });
    }
    draw(); render();
  }
  const cleared = new Set(HUB.history('advisory-clear').map(m => m.advId));
  for (const m of HUB.history('advisory')) { advIn(m, false); const a = advs.get(m.advId); if (a && cleared.has(m.advId)) a.cleared = true; }
  HUB.on('advisory', m => advIn(m, true));
  HUB.on('advisory-clear', m => { const a = advs.get(m.advId); if (a) { a.cleared = true; a.text = m.text; } draw(); render(); });
  function noticeIn(m, live) {
    if (m.area !== me.area) return;
    const had = notices.get(m.planId); if (had && had.at > m.at) return;
    notices.set(m.planId, m);
    if (live) {
      HUB.send('notice-receipt', { noticeId: m.noticeId });
      unreadA++; badges();
      SH.notify({ app: 'SAARTHI · Planned in your area', title: m.title, body: m.stage === 'cancelled' ? m.body : `${m.plan ? `Plan: ${m.plan}. ` : ''}${m.body}`, kind: 'warn', ms: 12000,
        onOpen: () => { HUB.send('notice-receipt', { noticeId: m.noticeId, seen: true }); show('alerts'); } });
    }
    render();
  }
  for (const m of HUB.history('plan-notice')) noticeIn(m, false);
  HUB.on('plan-notice', m => noticeIn(m, true));
  // ------------------------------------------------------------------ signals: ask for a green, the survey
  HUB.on('signal-reply', m => {
    const r = sigReqs.get(m.reqId); if (!r) return;
    r.reply = m;
    unreadS++; badges();
    SH.notify({ app: 'SAARTHI · Control room', title: m.ok ? `Green approved: ${r.msg.road}` : 'Green request declined', body: m.text, kind: m.ok ? 'ok' : 'warn', ms: 9000, onOpen: () => show('signal') });
    render();
  });
  HUB.on('amb-signal', m => { // an ambulance is about to reach a signal near this officer
    if (m.to !== me.id) return;
    SH.notify({ app: m.corridor ? 'SAARTHI · Green corridor' : 'SAARTHI · Control room', title: `${m.corridor ? 'Turn it green: a' : 'A'}mbulance at ${m.sigName} in about ${m.inText}`, body: `Coming along ${m.road || 'the road'} to ${m.hospital || 'the hospital'}. Clear the junction and hold the cross traffic.`, kind: 'crit', ms: 20000, sound: true });
  });
  for (const m of HUB.history('signal-request')) if (m.from === me.id) sigReqs.set(m.reqId, { msg: m, reply: null });
  for (const m of HUB.history('signal-reply')) { const r = sigReqs.get(m.reqId); if (r) r.reply = m; }
  HUB.on('report-update', m => { const r = myReports.get(m.reportId); if (!r) return; r.updates.push(m); SH.notify({ app: 'SAARTHI · Control room', title: 'Update on your report', body: m.text, kind: 'ok', ms: 8000 }); render(); });
  HUB.on('reset', () => { tasks.clear(); advs.clear(); notices.clear(); myReports.clear(); sigReqs.clear(); ride.rt = null; unreadA = unreadT = unreadS = 0; badges(); draw(); render(); });

  let presAt = 0;
  setInterval(() => { // every second when driving to a task (the control room's map moves smoothly), else every 3 s
    if (!ride.rt && Date.now() - presAt < 3000) return; presAt = Date.now();
    const p = pos(), t = current();
    HUB.send('presence', { lat: +p.lat.toFixed(6), lng: +p.lng.toFixed(6), gps: src.mode === 'gps', status: t ? t.status : 'free', detail: here ? `near ${G.roadName(here)}` : '' });
  }, 1000);
  window.addEventListener('beforeunload', () => HUB.send('bye', {}));

  // ------------------------------------------------------------------ the sheet
  function header() {
    const t = current();
    $('#o-beat').textContent = here ? `Near ${G.roadName(here)}` : A.short;
    const el = $('#o-state');
    el.textContent = t ? (t.status === 'sent' ? 'New task' : t.status === 'accepted' ? 'On the way' : 'On scene') : 'On duty · free';
    el.classList.toggle('busy', !!t);
  }
  function badges() { $('#o-tn').hidden = !unreadT; $('#o-tn').textContent = unreadT; $('#o-an').hidden = !unreadA; $('#o-an').textContent = unreadA; $('#o-sn').hidden = !unreadS; $('#o-sn').textContent = unreadS; }
  function show(t) { tab = t; document.querySelectorAll('#o-tabs button').forEach(b => b.classList.toggle('on', b.dataset.t === tab)); render(); draw(); }
  document.querySelectorAll('#o-tabs button').forEach(b => b.addEventListener('click', () => show(b.dataset.t)));
  const away = t => (t.msg.lat != null ? G.km(G.dist(pos(), { lat: t.msg.lat, lng: t.msg.lng })) : '');
  function tick() { const el = $('#o-left'); if (el && ride.rt) el.textContent = `${G.mins(ride.rt.duration * (1 - ride.d / ride.rt.total))} · ${G.km(ride.rt.total - ride.d)} to go`; }

  // ------------------------------------------------------------------ a place typed in "Where" (another road, a flyover, a landmark)
  // Google's place search near the officer finds it; the report then goes there (its pin on the controller's map), not
  // to where the officer stands. The first match is used; the others can be picked instead.
  const autoWhere = () => (here ? G.roadName(here) + (here.road && here.area ? `, ${here.area}` : '') : '');
  let findSeq = 0, findTimer = null;
  function findTyped(text) {
    clearTimeout(findTimer);
    const q = (text || '').trim(), seq = ++findSeq;
    if (q.length < 3 || q === autoWhere()) { Object.assign(report, { at: null, matches: [], finding: false }); placeLine(); draw(); return; }
    report.finding = true; placeLine();
    findTimer = setTimeout(async () => {
      let ms = [];
      try { ms = (await G.places(q, pos())).slice(0, 4); } catch (e) { ms = []; }
      if (seq !== findSeq) return;
      report.matches = ms; report.finding = false;
      await pickMatch(0, seq);
    }, 700);
  }
  async function pickMatch(i, seq) {
    const p0 = (report.matches || [])[i];
    let at = null;
    if (p0) {
      try { const d = p0.lat != null ? p0 : Object.assign({}, p0, await G.place(p0.id)); if (d.lat != null) at = { lat: d.lat, lng: d.lng, name: p0.name, more: p0.more || '', i }; } catch (e) { at = null; }
    }
    if (seq != null && seq !== findSeq) return;
    report.at = at; placeLine(); draw();
    if (at && map) { const b = new gm.LatLngBounds(); b.extend(at); b.extend(pos()); map.fitBounds(b, 50); follow = false; }
  }
  function placeLine() {
    const el = $('#r-at'); if (!el) return;
    const q = (report.where || '').trim(), others = (report.matches || []).map((m, i) => [m, i]).filter(([, i]) => !report.at || i !== report.at.i);
    el.innerHTML = report.finding ? 'Finding it on the map…'
      : report.at ? `📍 <b>${esc(report.at.name)}</b>${report.at.more ? `, ${esc(report.at.more)}` : ''} · ${G.km(G.dist(pos(), report.at))} from you. The report and its pin go there.`
        + (others.length ? `<br>Not this one? ${others.map(([m, i]) => `<button class="linkbtn" data-m="${i}">${esc(m.name)}</button>`).join(' · ')}` : '')
      : q && q !== autoWhere() ? 'Not found on the map: the report uses your position.' : 'Your position is used.';
    el.querySelectorAll('button[data-m]').forEach(b => b.addEventListener('click', () => pickMatch(+b.dataset.m)));
  }
  function sendReport(kind, note, where, at) {
    const me0 = pos(), p = at || me0; // at: a place the officer typed and the map found; otherwise where the officer is
    const m = HUB.send('report', { reportId: `rep-${Date.now().toString(36)}`, kind, where: where || (here ? G.roadName(here) : `${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}`), lat: p.lat, lng: p.lng, note: note || '',
      typed: !!at, byLat: me0.lat, byLng: me0.lng, away: at ? Math.round(G.dist(me0, at)) : 0 });
    myReports.set(m.reportId, { msg: m, updates: [] });
    SH.notify({ app: 'SAARTHI', title: 'Sent to the control room', body: 'It is in their Needs attention list now.', kind: 'ok', ms: 5000, sound: false });
    show('alerts');
    return m;
  }
  function askGreen(sg, road, mins, why) {
    const m = HUB.send('signal-request', { reqId: `sig-${Date.now().toString(36)}`, sigId: sg.id, sigName: sg.name, road, mins, why, lat: sg.lat, lng: sg.lng, inferred: sg.src === 'inferred' && !sg.status });
    sigReqs.set(m.reqId, { msg: m, reply: null }); askFor = null; sigFocus = sg.id;
    SH.notify({ app: 'SAARTHI', title: 'Asked the control room', body: `Green on ${m.road} at ${sg.name} for ${m.mins} min.`, kind: 'ok', ms: 5000, sound: false });
    show('signal');
    return m;
  }
  function render() {
    header();
    const el = $('#o-sheet');
    if (tab === 'tasks') {
      unreadT = 0; badges();
      const t = current(), past = [...tasks.values()].filter(x => x !== t).sort((a, b) => b.msg.at - a.msg.at).slice(0, 5);
      const steps = ['sent', 'accepted', 'arrived', 'cleared'], k = t ? steps.indexOf(t.status) : -1;
      el.innerHTML = (t ? `<div class="taskcard"><div class="k">Task from the control room · ${SH.hhmm(t.msg.at)}</div><b>${esc(t.msg.title)}</b>
          <p>${esc(t.msg.where)}${t.msg.note ? ` · ${esc(t.msg.note)}` : ''}<br>Sent by ${esc(t.msg.name || 'control room')} · ${away(t)} away</p>
          <div class="steps">${steps.slice(1).map((s, i) => `<span class="${i < k ? 'on' : ''}"></span>`).join('')}</div>
          ${t.status === 'sent' ? '<div class="btnrow"><button class="btn btn-primary" data-s="accepted">Accept</button><button class="btn btn-ghost" data-s="declined">Can\'t take it</button></div>'
            : t.status === 'accepted' ? `<p class="muted2">${ride.rt ? `Route in live traffic: <b id="o-left"></b>` : src.mode === 'gps' ? 'Ride there: you are marked on scene when you arrive.' : 'Finding the route…'}</p>
              <div class="btnrow">${src.mode === 'demo' && ride.rt ? `<div class="seg speed"><button data-m="1" class="${ride.mul === 1 ? 'on' : ''}">1×</button><button data-m="5" class="${ride.mul === 5 ? 'on' : ''}">5×</button><button data-m="10" class="${ride.mul === 10 ? 'on' : ''}">10×</button></div>` : ''}<button class="btn btn-sm btn-ghost" data-s="arrived">I'm there</button></div>`
            : `<label class="muted2">Note for the control room (optional)<input id="o-note" maxlength="100" placeholder="e.g. vehicles moved to the side, tow called"></label><button class="btn btn-primary" data-s="cleared">Cleared: road open</button>`}
        </div>` : '<h3>No task right now</h3><p class="muted2">You are on duty. New tasks from the control room arrive here as a notification.</p>')
        + `<div class="seg srcsel" style="margin-top:10px"><button data-src="gps" class="${src.mode === 'gps' ? 'on' : ''}"${src.gps && G.dist(src.gps, A.c) <= 40000 ? '' : ' disabled'}>My GPS</button><button data-src="demo" class="${src.mode === 'demo' ? 'on' : ''}">Demo position</button></div>
          <p class="muted2" style="margin-top:4px">${src.mode === 'gps' ? esc(src.note) : `Tap the map to stand somewhere else. ${src.gps ? '' : esc(src.note)}`}</p>`
        + (past.length ? `<ul class="feed">${past.map(x => `<li class="done"><div class="h"><span>${esc(x.msg.where)}</span><span>${SH.hhmm(x.msg.at)}</span></div><b>${esc(x.msg.title)}</b><p>${x.status === 'cleared' ? 'Cleared' : x.status === 'declined' ? 'Declined' : x.status}</p></li>`).join('')}</ul>` : '');
      el.querySelectorAll('button[data-s]').forEach(b => b.addEventListener('click', () => setStatus(t, b.dataset.s, ($('#o-note') || {}).value)));
      el.querySelectorAll('.speed button').forEach(b => b.addEventListener('click', () => { ride.mul = +b.dataset.m; render(); }));
      el.querySelectorAll('[data-src]').forEach(b => b.addEventListener('click', () => { src.mode = b.dataset.src; roadAt = 0; whereAmI(); draw(); render(); }));
      tick();
    } else if (tab === 'report') {
      el.innerHTML = `<h3>Report from the spot</h3>
        <div class="kinds">${KINDS.map(([k, ic, t]) => `<button data-k="${k}" class="${report.kind === k ? 'on' : ''}"><span>${ic}</span>${t}</button>`).join('')}</div>
        <label>Where <small class="muted2">(from your position; you can change it)</small><input id="r-where" maxlength="90" value="${esc(report.where != null ? report.where : here ? G.roadName(here) + (here.road && here.area ? `, ${here.area}` : '') : '')}" placeholder="Finding your road…"></label>
        <p class="muted2" id="r-at" style="margin:-6px 0 10px;font-size:12px"></p>
        <label>Details (optional)<input id="r-note" maxlength="120" value="${esc(report.note || '')}" placeholder="e.g. truck broken down, left lane blocked"></label>
        <button class="btn btn-primary" id="r-send">Send to the control room</button>
        <p class="muted2" style="margin-top:8px">The control room sees it on its map: at the place above if you typed one, otherwise where you are.</p>`;
      // what the officer typed stays while the position (and the road name) updates
      $('#r-where').addEventListener('input', e => { report.where = e.target.value; findTyped(e.target.value); });
      placeLine(); draw();
      $('#r-note').addEventListener('input', e => { report.note = e.target.value; });
      el.querySelectorAll('button[data-k]').forEach(b => b.addEventListener('click', () => { report.kind = b.dataset.k; render(); }));
      $('#r-send').addEventListener('click', () => {
        const w = $('#r-where').value.trim();
        sendReport(report.kind, $('#r-note').value.trim(), w || undefined, report.at || undefined);
        Object.assign(report, { where: null, note: '', at: null, matches: [] }); draw(); render();
      });
    } else if (tab === 'signal') {
      unreadS = 0; badges();
      const p = pos(), list = SG.near(p, me.area, 6, true);
      if (sigFocus) { const f = SG.list(me.area, true).find(x => x.id === sigFocus); if (f && !list.some(x => x.id === f.id)) list.unshift(Object.assign(f, { away: G.dist(p, f) })); }
      const mine = [...sigReqs.values()].sort((a, b) => b.msg.at - a.msg.at).slice(0, 5);
      const reqTxt = r => r.reply ? (r.reply.ok ? `Approved${r.reply.until ? `, green until ${SH.hhmm(r.reply.until)}` : ''}` : `Declined${r.reply.note ? `: ${esc(r.reply.note)}` : ''}`) : 'Waiting for the control room…';
      el.innerHTML = `<h3>Signals near you</h3>
        <p class="muted2" style="margin:-4px 0 8px">From OpenStreetMap: Google Maps does not show signals. Tell us what you see; it fixes the map for everyone.</p>
        <ul class="feed sig-list">${list.map(x => `<li class="${x.id === sigFocus ? 'mine' : ''}" data-sig="${esc(x.id)}"><div class="h"><span>${esc(SG.SRC[x.src])}</span><span>${G.km(x.away)}</span></div>
          <b>${esc(x.name)}</b><p><i class="sigdot" style="background:${SG.color(x)}"></i>${esc(SG.label(x))}${x.checkedBy ? ` · ${esc(x.checkedBy)}, ${SH.hhmm(x.checkedAt)}` : ''}</p>
          ${askFor === x.id ? `<div class="askform"><label>Green for<select id="g-road">${(x.roads.length ? x.roads : [x.name]).map(r => `<option>${esc(r)}</option>`).join('')}</select></label>
              <div class="row2"><label>For<select id="g-mins"><option value="2">2 min</option><option value="5" selected>5 min</option><option value="10">10 min</option></select></label>
              <label>Why<select id="g-why"><option>Clear a jam</option><option>Ambulance / fire</option><option>VIP convoy</option><option>Clearing a crash</option><option>Other</option></select></label></div>
              <div class="btnrow"><button class="btn btn-primary btn-sm" data-a="send">Ask the control room</button><button class="btn btn-ghost btn-sm" data-a="cancel">Cancel</button></div></div>`
            : `<div class="acts">${x.status === 'none' ? '' : '<button class="btn btn-sm btn-primary" data-a="ask">Ask for green</button>'}<button class="btn btn-sm" data-a="working">Working</button><button class="btn btn-sm" data-a="broken">Not working</button><button class="btn btn-sm" data-a="flashing">Blinking</button><button class="btn btn-sm btn-ghost" data-a="none">No signal here</button></div>`}</li>`).join('') || '<li class="empty">No signal mapped near you.</li>'}</ul>
        <button class="btn btn-sm btn-ghost" id="g-add" style="margin-top:8px">+ There is a signal where I am, not on this list</button>
        ${mine.length ? `<h3 style="margin-top:14px">My green requests</h3><ul class="feed">${mine.map(r => `<li class="${r.reply ? (r.reply.ok ? 'mine' : 'done') : ''}"><div class="h"><span>${esc(r.msg.sigName)}</span><span>${SH.hhmm(r.msg.at)}</span></div><b>Green on ${esc(r.msg.road)} for ${r.msg.mins} min</b><p>${esc(r.msg.why)} · ${reqTxt(r)}</p></li>`).join('')}</ul>` : ''}`;
      el.querySelectorAll('li[data-sig]').forEach(li => {
        const sg = list.find(x => x.id === li.dataset.sig);
        li.querySelectorAll('button[data-a]').forEach(b => b.addEventListener('click', () => {
          const a = b.dataset.a;
          if (a === 'ask') { askFor = sg.id; render(); }
          else if (a === 'cancel') { askFor = null; render(); }
          else if (a === 'send') {
            askGreen(sg, $('#g-road').value, +$('#g-mins').value, $('#g-why').value);
          } else {
            SG.survey(sg, a);
            SH.notify({ app: 'SAARTHI', title: 'Thank you', body: `${sg.name}: ${SG.STATUS[a]}. The control room's map shows it now.`, kind: 'ok', ms: 4000, sound: false });
          }
        }));
      });
      $('#g-add').addEventListener('click', () => {
        const name = here && here.road ? here.road : `Signal near ${here ? G.roadName(here) : 'here'}`;
        const m = SG.add(pos(), name); sigFocus = m.sigId;
        SH.notify({ app: 'SAARTHI', title: 'Signal added', body: `${name}, where you are. The control room sees it now.`, kind: 'ok', ms: 5000, sound: false });
      });
    } else {
      unreadA = 0; badges();
      const list = [...advs.values()].sort((a, b) => b.msg.at - a.msg.at);
      const coming = [...notices.values()].filter(n => n.end >= Date.now()).sort((x, y) => x.start - y.start);
      for (const n of coming) HUB.send('notice-receipt', { noticeId: n.noticeId, seen: true });
      const day = ms => new Date(ms).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
      el.innerHTML = (coming.length ? `<h3>Planned in your area</h3><ul class="feed">${coming.map(n => `<li class="${n.stage === 'cancelled' ? 'done' : ''}"><div class="h"><span>${esc(n.kindName || 'Planned')}</span><span>${day(n.start)}</span></div>
          <b>${esc(n.title)}</b><p>${esc(n.body)}</p>${(n.actions || []).length && n.stage !== 'cancelled' ? `<details><summary>Plan steps for police</summary><ol class="plan-steps">${n.actions.map(x => `<li><b>${esc(x.when)}</b> ${esc(x.what)}</li>`).join('')}</ol></details>` : ''}</li>`).join('')}</ul><div style="height:12px"></div>` : '')
        + `<h3>Advisories in the area</h3><ul class="feed">${list.length ? list.map(a => `<li class="${a.cleared ? 'done' : ''}"><div class="h"><span>${esc(a.msg.name || 'Control room')}</span><span>${SH.hhmm(a.msg.at)}</span></div><b>${esc(a.msg.title)}</b><p>${esc(a.cleared ? a.text || 'Open again.' : a.msg.body)}</p></li>`).join('') : '<li class="empty">No advisories in the area.</li>'}</ul>`
        + (myReports.size ? `<h3 style="margin-top:14px">My reports</h3><ul class="feed">${[...myReports.values()].sort((a, b) => b.msg.at - a.msg.at).map(r => `<li><div class="h"><span>${esc(r.msg.where)}</span><span>${SH.hhmm(r.msg.at)}</span></div><b>${esc((KINDS.find(k => k[0] === r.msg.kind) || [])[2] || r.msg.kind)}</b><p>${esc(r.updates.length ? r.updates[r.updates.length - 1].text : 'With the control room.')}</p></li>`).join('')}</ul>` : '');
    }
  }
  whereAmI(); render();
  // for the assistant (voice or typed commands): the same actions as the buttons
  window.SAARTHI_LIVE = {
    role: 'police', area: me.area, get map() { return map; }, pos, here: () => here, current, KINDS,
    status: (st, note) => { const t = current(); if (t) setStatus(t, st, note); return t; },
    report: sendReport, askGreen, survey: (sg, st) => SG.survey(sg, st), signals: () => SG.near(pos(), me.area, 8, true),
    advs: () => [...advs.values()], notices: () => [...notices.values()], greens: () => [...sigReqs.values()],
    show, demo: () => src.mode === 'demo', fast: m => { ride.mul = m; render(); },
  };
})();
