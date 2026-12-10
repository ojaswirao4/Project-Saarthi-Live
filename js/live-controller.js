/* SAARTHI Live: the traffic controller's control room.
 *
 * A Google map of the area with live traffic, and on it, in real time: every citizen and officer logged in (their real
 * GPS position, or demo position), the route of each citizen on a trip, reports from the road, and the roads closed.
 *  - Live: Needs attention (reports: send the nearest officer, draft an advisory), the advisories out now (who got
 *    each one, opened it, took the way round), who is online, and the log.
 *  - Close a road: pick the stretch on the map (dots clicked along the road, joined in order), the reason and how
 *    long; SAARTHI drafts the message; it goes to the citizens whose route uses the road (at the start of the ride),
 *    anyone within 500 m, and the officers of the area.
 *  - Planned events: a protest / rally (notice 10 days and 1 day before), a VIP movement or a big event (1 day before),
 *    with the road on the map; on the day it closes the road by itself.
 *  - Signals (from OpenStreetMap: Google has none): on the map with the officers' survey; officers ask for a green;
 *    a signal reported not working shows up in Needs attention.
 *  - Ambulance: where it sets off and the hospital; Google's route in live traffic; the signals on the way (OSM) and
 *    when it reaches each; drivers on the route are told to keep left; a minute before each signal SAARTHI asks the
 *    controller to turn it green, and tells the officers near it.
 * No simulation: everything shown is live, from Google Maps, OpenStreetMap and the apps. */
(function () {
  'use strict';
  const HUB = window.SAARTHI_HUB, SH = window.SAARTHI_SHELL, G = window.SAARTHI_GMAPS, SG = window.SAARTHI_SIGNALS;
  const me = HUB.session(), A = G.AREAS[me.area] || G.AREAS.fco;
  const $ = s => document.querySelector(s), esc = SH.esc;
  const REASONS = [['waterlogging', 'Waterlogging'], ['crash', 'Crash'], ['works', 'Road works'], ['protest', 'Protest / rally'], ['vip', 'VIP movement'], ['event', 'Event'], ['tree', 'Fallen tree'], ['other', 'Other']];
  const KIND = { crash: 'Crash', breakdown: 'Breakdown', parking: 'Illegal parking', jam: 'Heavy jam', signal: 'Signal not working', waterlogging: 'Waterlogging', pothole: 'Pothole', other: 'Other', info: 'Info', tow: 'Tow truck needed', backup: 'Backup needed' };
  const clock = (t = Date.now()) => new Date(t).toTimeString().slice(0, 5);

  let tab = 'live';
  const reports = new Map();   // reportId -> { msg, task, status, dismissed }
  const tasks = new Map();     // taskId -> { msg, status, note }
  const advs = new Map();      // advId -> { msg, rec: Map(user -> {name, role, where, seen, choice}), cleared }
  const logs = [];
  const log = (text) => { logs.unshift({ at: Date.now(), text }); if (logs.length > 60) logs.pop(); if (tab === 'live') render(); };

  // ------------------------------------------------------------------ map
  let map = null, gm = null;
  const marks = { people: new Map(), routes: new Map(), reports: new Map(), closures: new Map(), draft: null, draftEnds: [], sigs: new Map(), amb: new Map(), ambDraft: [], cor: new Map() };
  let info = null;
  G.map($('#k-map'), A.c, 15, { mapType: true }).then(m => {
    map = m; gm = window.google.maps; info = new gm.InfoWindow();
    map.addListener('click', e => onMapClick({ lat: e.latLng.lat(), lng: e.latLng.lng() }));
    drawAll(); if (tab === 'live') render(); // the reports' small maps need Google Maps loaded
  }).catch(() => {});

  const citizens = () => HUB.people('citizen', me.area), officers = () => HUB.people('police', me.area);
  function pin(key, store, p, ic, title, html, z) {
    let mk = store.get(key);
    if (!mk) { mk = new gm.Marker({ map, zIndex: z || 30, title, optimized: store !== marks.people }); mk.addListener('click', () => { info.setContent(mk.html || title); info.open({ map, anchor: mk }); }); store.set(key, mk); }
    mk.setPosition(p); mk.setIcon(ic); mk.html = html; mk.setTitle(title);
    return mk;
  }
  // People move smoothly on the map: each new position is reached by gliding over the time since the last one (about
  // a second when driving), and a citizen's route line starts where their dot is shown, so nothing is left behind.
  const glides = new Map(); // from -> { a, b, t0, dur }
  function glideAt(g, now) { const t = g.dur ? Math.min(1, (now - g.t0) / g.dur) : 1; return { lat: g.a.lat + (g.b.lat - g.a.lat) * t, lng: g.a.lng + (g.b.lng - g.a.lng) * t }; }
  function glideTo(key, p) {
    const now = performance.now(), g = glides.get(key);
    if (g && g.b.lat === p.lat && g.b.lng === p.lng) return glideAt(g, now);
    const cur = g ? glideAt(g, now) : p, far = G.dist(cur, p) > 600;
    glides.set(key, { a: far ? p : cur, b: p, t0: now, dur: g && !far ? Math.min(4500, Math.max(400, now - g.t0)) : 0 });
    return far ? p : cur;
  }
  let glideRouteAt = 0;
  (function glideFrame() {
    requestAnimationFrame(glideFrame);
    if (!map) return;
    const now = performance.now(), lines = now - glideRouteAt > 100;
    if (lines) glideRouteAt = now;
    for (const [k, g] of glides) {
      const mk = marks.people.get(k); if (!mk) { glides.delete(k); continue; }
      if (g.dur && now - g.t0 > g.dur + 50) continue; // arrived
      const p = glideAt(g, now); mk.setPosition(p);
      const r = marks.routes.get(k); if (r && lines && r.rest) r.setPath([p, ...r.rest]);
    }
  })();
  function drawPeople() {
    if (!map) return;
    const live = new Set();
    for (const c of citizens()) {
      if (c.lat == null) continue; live.add(c.from);
      pin(c.from, marks.people, glideTo(c.from, { lat: c.lat, lng: c.lng }), G.icon(window.google, 'dot', '#2a78d6'), c.name,
        `<b>${esc(c.name)}</b> · citizen<br>${c.onTrip ? `On a trip to ${esc(c.to || '')}${c.eta ? `, ${G.mins(c.eta)} to go` : ''}${c.speed ? ` · ${c.speed} km/h` : ''}` : 'Not on a trip'}<br><small>${c.gps ? 'Real GPS' : 'Demo position'}</small>`, 35);
      let r = marks.routes.get(c.from);
      if (c.onTrip && c.route && c.route.length > 1) {
        if (!r) { r = new gm.Polyline({ map, strokeColor: '#2a78d6', strokeOpacity: 0.45, strokeWeight: 4, clickable: false, zIndex: 5 }); marks.routes.set(c.from, r); }
        r.rest = c.route.slice(1); r.setPath([marks.people.get(c.from).getPosition().toJSON(), ...r.rest]);
      } else if (r) { r.setMap(null); marks.routes.delete(c.from); }
    }
    for (const o of officers()) {
      if (o.lat == null) continue; live.add(o.from);
      pin(o.from, marks.people, glideTo(o.from, { lat: o.lat, lng: o.lng }), G.icon(window.google, 'dot', '#1e3a8a'), o.name,
        `<b>${esc(o.name)}</b> · traffic police<br>${o.status === 'free' || !o.status ? 'Free' : o.status === 'accepted' ? 'On the way to a task' : o.status === 'arrived' ? 'On scene' : esc(o.status)}${o.detail ? `<br>${esc(o.detail)}` : ''}<br><small>${o.gps ? 'Real GPS' : 'Demo position'}</small>`, 36);
    }
    for (const [k, mk] of marks.people) if (!live.has(k)) { mk.setMap(null); marks.people.delete(k); const r = marks.routes.get(k); if (r) { r.setMap(null); marks.routes.delete(k); } }
  }
  function drawReports() {
    if (!map) return;
    for (const [id, r] of reports) {
      const open = !r.dismissed && r.status !== 'cleared';
      const mk = marks.reports.get(id);
      if (!open || r.msg.lat == null) { if (mk) { mk.setMap(null); marks.reports.delete(id); } continue; }
      pin(id, marks.reports, { lat: r.msg.lat, lng: r.msg.lng }, null, KIND[r.msg.kind] || r.msg.kind, // Google's red pin, as in the report's small map
        `<b>${esc(KIND[r.msg.kind] || r.msg.kind)}</b> · ${esc(r.msg.where)}<br>From ${esc(r.msg.name)} (${r.msg.role}) at ${clock(r.msg.at)}${r.msg.note ? `<br>${esc(r.msg.note)}` : ''}`, 40);
    }
  }
  function drawClosures() {
    if (!map) return;
    for (const [id, a] of advs) {
      let l = marks.closures.get(id);
      if (a.cleared || !(a.msg.path || []).length) { if (l) { l.setMap(null); marks.closures.delete(id); } continue; }
      if (!l) {
        const one = a.msg.path.length === 1;
        const col = a.msg.info ? '#7c3aed' : '#dc2626';
        l = one ? new gm.Circle({ map, center: a.msg.path[0], radius: 35, strokeColor: col, strokeWeight: 3, fillColor: col, fillOpacity: 0.35, clickable: false })
          : G.closedLine(gm, map, a.msg.path, { info: a.msg.info, w: 8 });
        marks.closures.set(id, l);
      }
    }
  }
  function drawDraft() {
    if (!map) return;
    if (marks.draft) { marks.draft.setMap(null); marks.draft = null; }
    if (marks.draftEdge) { marks.draftEdge.setMap(null); marks.draftEdge = null; }
    marks.draftEnds.forEach(m => m.setMap(null)); marks.draftEnds = [];
    const d = pick.target === 'plan' ? planDraft : draft;
    if (!d.path || !d.path.length) return;
    if (marks.draftEdge) { marks.draftEdge.setMap(null); marks.draftEdge = null; }
    if (d.path.length > 1) marks.draftEdge = new gm.Polyline({ map, path: d.path, strokeColor: '#ffffff', strokeOpacity: 1, strokeWeight: 15, clickable: false, zIndex: 24 });
    marks.draft = d.path.length > 1 ? new gm.Polyline({ map, path: d.path, strokeColor: '#ea580c', strokeOpacity: 1, strokeWeight: 9, clickable: false, zIndex: 25,
      icons: [{ icon: { path: 'M 0,-1 0,1', strokeOpacity: 1, strokeColor: '#fff', scale: 2 }, offset: '0', repeat: '16px' }] })
      : new gm.Circle({ map, center: d.path[0], radius: 35, strokeColor: '#f97316', strokeWeight: 3, fillColor: '#f97316', fillOpacity: 0.35, clickable: false });
    d.path.forEach((p, i) => { // every dot: drag it to move the line; while picking, a click on the last one is Done
      const mk = new gm.Marker({ map, position: p, icon: G.icon(window.google, 'dot', '#ea580c'), draggable: true, zIndex: 26, title: 'Drag to adjust' });
      mk.addListener('dragend', e => { d.path[i] = { lat: e.latLng.lat(), lng: e.latLng.lng() }; d.len = lenOf(d.path); drawDraft(); if (pick.on) dotsBar(); else render(); });
      mk.addListener('click', () => { if (pick.on && i === d.path.length - 1) finishDots(); });
      marks.draftEnds.push(mk);
    });
  }
  function drawSignals() {
    if (!map) return;
    const live = new Set();
    for (const sg of SG.list(me.area)) {
      live.add(sg.id);
      const held = [...sigReqs.values()].find(r => r.msg.sigId === sg.id && r.reply && r.reply.ok && r.reply.until > Date.now());
      pin(sg.id, marks.sigs, sg, SG.icon(window.google, sg, !!held), sg.name,
        `<b>${esc(sg.name)}</b><br>${esc(SG.SRC[sg.src])}<br>${esc(SG.label(sg))}${sg.checkedBy ? ` · checked by ${esc(sg.checkedBy)} at ${clock(sg.checkedAt)}` : ''}${held ? `<br><b>Green on ${esc(held.msg.road)} until ${clock(held.reply.until)}</b>` : ''}<br><small>Signal data © OpenStreetMap contributors</small>`, 28);
    }
    for (const [k, mk] of marks.sigs) if (!live.has(k)) { mk.setMap(null); marks.sigs.delete(k); }
  }
  SG.onChange(m => {
    drawSignals();
    if (m && (m.status === 'broken' || m.status === 'flashing') && Date.now() - m.at < 60e3) {
      SH.notify({ app: 'SAARTHI · Signal survey', title: `${m.sigName}: ${SG.STATUS[m.status].toLowerCase()}`, body: `Reported by ${m.name}.`, kind: 'warn', ms: 9000 });
      log(`${m.name}: signal at ${m.sigName} ${SG.STATUS[m.status].toLowerCase()}`);
    } else if (m && Date.now() - m.at < 60e3) log(`${m.name} checked the signal at ${m.sigName}: ${SG.STATUS[m.status].toLowerCase()}`);
    if (tab === 'live') render();
  });
  // A small live map in each open report's card: Google's red pin at the spot (the place the officer typed, or where
  // the reporter was), live traffic, closed roads in red, and the officer in blue when they reported another place.
  // Kept between redraws of the list (one map per report); a click shows the spot on the big map.
  const snaps = new Map(); // reportId -> { el, map, lines: Map(advId -> Polyline) }
  function snapFor(r) {
    let s = snaps.get(r.msg.reportId);
    if (!s) {
      const el = document.createElement('div'); el.className = 'rep-snap'; el.title = 'Show on the big map';
      const p = { lat: r.msg.lat, lng: r.msg.lng };
      const m = new gm.Map(el, { center: p, zoom: 17, disableDefaultUI: true, gestureHandling: 'none', clickableIcons: false, keyboardShortcuts: false });
      new gm.TrafficLayer().setMap(m);
      new gm.Marker({ map: m, position: p, clickable: false, zIndex: 10 });
      const by = r.msg.typed && r.msg.byLat != null ? { lat: r.msg.byLat, lng: r.msg.byLng } : null;
      if (by) {
        new gm.Marker({ map: m, position: by, clickable: false, icon: G.icon(window.google, 'dot', '#1e3a8a') }); // seen if near
      }
      el.addEventListener('click', () => showAt(p, 17));
      s = { el, map: m, lines: new Map() }; snaps.set(r.msg.reportId, s);
    }
    for (const [id, a] of advs) { // closed roads now (a road closed from this report shows here too)
      const on = !a.cleared && (a.msg.path || []).length > 0, col = a.msg.info ? '#7c3aed' : '#dc2626';
      let l = s.lines.get(id);
      if (on && !l) s.lines.set(id, a.msg.path.length === 1 // one point: 35 m around it, as on the big map
        ? new gm.Circle({ map: s.map, center: a.msg.path[0], radius: 35, strokeColor: col, strokeWeight: 3, fillColor: col, fillOpacity: 0.35, clickable: false })
        : G.closedLine(gm, s.map, a.msg.path, { info: a.msg.info, w: 6, z: 5 }));
      else if (!on && l) { l.setMap(null); s.lines.delete(id); }
    }
    return s;
  }
  function placeSnaps(el) {
    if (!gm) return;
    el.querySelectorAll('[data-snap]').forEach(slot => { const r = reports.get(slot.dataset.snap); if (r && r.msg.lat != null) slot.replaceWith(snapFor(r).el); });
  }
  function drawAll() { drawPeople(); drawReports(); drawClosures(); drawDraft(); drawSignals(); }
  setInterval(() => { drawPeople(); stats(); if (tab === 'live') renderPeopleOnly(); }, 2000);

  function stats() {
    const cs = citizens(), os = officers();
    const openR = [...reports.values()].filter(r => !r.dismissed && r.status !== 'cleared').length;
    const closed = [...advs.values()].filter(a => !a.cleared && !a.msg.info).length;
    $('#k-stats').innerHTML = `<span class="live">● LIVE ${clock()}</span><span><b>${cs.length}</b>citizen${cs.length === 1 ? '' : 's'}</span><span><b>${cs.filter(c => c.onTrip).length}</b>on a trip</span>`
      + `<span><b>${os.length}</b>officer${os.length === 1 ? '' : 's'}</span><span><b>${openR}</b>open report${openR === 1 ? '' : 's'}</span><span><b>${closed}</b>road${closed === 1 ? '' : 's'} closed</span>`;
  }

  // ------------------------------------------------------------------ picking a road on the map (two clicks)
  const pick = { on: false, target: 'close', a: null };
  function startPick(target) {
    pick.on = true; pick.target = target; pick.a = null;
    if (target === 'amb') { showPick('Click where the ambulance sets off'); return; }
    const d = target === 'plan' ? planDraft : draft; d.path = []; d.road = null;
    drawDraft(); dotsBar();
  }
  function showPick(text, buttons = []) {
    const el = $('#k-pick');
    el.hidden = !text; if (!text) return;
    el.innerHTML = `${esc(text)}${buttons.map((b, i) => `<button data-b="${i}">${esc(b[0])}</button>`).join('')}<button id="k-pick-x">Cancel</button>`;
    buttons.forEach((b, i) => el.querySelector(`[data-b="${i}"]`).addEventListener('click', b[1]));
    $('#k-pick-x').addEventListener('click', () => {
      pick.on = false; showPick(null);
      if (pick.target !== 'amb') { const d = pick.target === 'plan' ? planDraft : draft; d.path = []; d.road = null; drawDraft(); render(); }
    });
  }
  // the nearest point of a line to p, and how far (metres)
  function closestOn(p, path) {
    const ky = 111320, kx = ky * Math.cos(p.lat * Math.PI / 180);
    let best = { d: Infinity, pt: path[0] };
    for (let i = 0; i < path.length; i++) {
      const a = path[i], b = path[Math.min(i + 1, path.length - 1)];
      const ax = (a.lng - p.lng) * kx, ay = (a.lat - p.lat) * ky, dx = (b.lng - a.lng) * kx, dy = (b.lat - a.lat) * ky, L = dx * dx + dy * dy;
      const t = L ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L)) : 0, x = ax + dx * t, y = ay + dy * t, dd = Math.hypot(x, y);
      if (dd < best.d) best = { d: dd, pt: { lat: p.lat + y / ky, lng: p.lng + x / kx } };
    }
    return best;
  }
  // how much of a line (0..1) runs along a road already closed (within 12 m)
  function overlapClosed(path) {
    const cl = [...advs.values()].filter(a => !a.cleared && (a.msg.path || []).length > 1).map(a => a.msg.path);
    if (!cl.length) return 0;
    let n = 0, k = 0;
    for (let i = 0; i < path.length; i += 2) { k++; if (cl.some(c => closestOn(path[i], c).d < 12)) n++; }
    return k ? n / k : 0;
  }
  // A road's line lined up with the clicks: TomTom (and at times Google) draws a divided road as one line down the
  // middle, a few metres off the carriageway seen on the map. The ends are moved onto the clicks (at most 18 m, checked
  // before) and every point between by a share of that, along the way: the road's shape, on the side that was clicked.
  function onClicks(path, x, y) {
    if (path.length < 2) return path;
    const cum = [0]; for (let i = 1; i < path.length; i++) cum.push(cum[i - 1] + G.dist(path[i - 1], path[i]));
    const T = cum[cum.length - 1] || 1, a = path[0], b = path[path.length - 1];
    const va = { lat: x.lat - a.lat, lng: x.lng - a.lng }, vb = { lat: y.lat - b.lat, lng: y.lng - b.lng };
    return path.map((q, i) => { const t = cum[i] / T; return { lat: q.lat + va.lat + (vb.lat - va.lat) * t, lng: q.lng + va.lng + (vb.lng - va.lng) * t }; });
  }
  // Picking the closed stretch: dots clicked along the road, in order, joined by straight lines (as many as the bends
  // need). Undo takes the last dot back, Done (or a click on the last dot) finishes; one dot alone is a closure of
  // 35 m round it. Every dot can be dragged afterwards to adjust the line.
  const lenOf = path => path.reduce((t, q, i) => (i ? t + G.dist(path[i - 1], q) : 0), 0);
  function dotsBar() {
    const d = pick.target === 'plan' ? planDraft : draft, n = d.path.length;
    showPick(n ? `${n} dot${n > 1 ? 's' : ''}${n > 1 ? ` · ${G.km(lenOf(d.path))}` : ''}: click the next dot along the road, then Done`
      : 'Click dots along the road to close, in order (on a divided road, on the side to close)',
      n ? [['Undo', () => { d.path.pop(); drawDraft(); dotsBar(); }], ['Done', finishDots]] : []);
  }
  async function finishDots() {
    const d = pick.target === 'plan' ? planDraft : draft;
    pick.on = false; showPick(null);
    if (!d.path.length) { drawDraft(); render(); return; }
    d.len = lenOf(d.path);
    await nameDraft(d, null);
  }
  async function nameDraft(d, via) { // the road's name and area, from the middle of the stretch
    const mid = d.path[Math.floor(d.path.length / 2)];
    d.road = '…'; render();
    const [r1, r2] = await Promise.all([G.road(mid), G.road(d.path[0])]);
    d.road = (r1 && r1.road) || via || G.roadName(r1); d.near = (r1 && r1.area) || (r2 && r2.area);
    if (d === draft) redraft();
    drawDraft(); render();
  }
  async function onMapClick(p) {
    if (!pick.on) return;
    if (pick.target === 'amb') { pick.on = false; showPick(null); ambDraft.from = p; ambDraft.fromName = '…'; render(); ambPlan(); G.road(p).then(r => { ambDraft.fromName = G.roadName(r); render(); }); return; }
    const d = pick.target === 'plan' ? planDraft : draft;
    d.path.push(p); d.len = lenOf(d.path);
    drawDraft(); dotsBar();
  }
  // The road between two points, found by asking for the drive (for the assistant: "close X from here to there").
  async function roadBetween(d, A, B) {
    let via = null;
    if (G.dist(A, B) < 25) d.path = [A];
    else {
      try {
        // The road between the two clicks, on the side that was clicked, and only ever along a real road. Google (or
        // TomTom) is asked both ways, facing the way of travel: on a divided road that starts each drive on the
        // carriageway going that way. A drive may loop round first (one-way, U-turn cut); only the part of it that runs
        // from one click to the other is kept. Of these, the one through the clicks wins, and not one already closed.
        const straight = G.dist(A, B);
        const part = (rt, x, y) => { // the shortest part of a drive running from beside x to beside y (within 18 m)
          const ky = 111320, kx = ky * Math.cos(x.lat * Math.PI / 180), P = rt.path;
          const by = q => { // every place the drive passes within 18 m of q: { at: metres along, pt, s: segment }
            const out = [];
            for (let k = 0; k < P.length - 1; k++) {
              const a = P[k], c = P[k + 1], ax = (a.lng - q.lng) * kx, ay = (a.lat - q.lat) * ky, dx = (c.lng - a.lng) * kx, dy = (c.lat - a.lat) * ky, L = dx * dx + dy * dy;
              const t = L ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L)) : 0, ex = ax + dx * t, ey = ay + dy * t, d = Math.hypot(ex, ey);
              if (d <= 18) out.push({ at: rt.cum[k] + (rt.cum[k + 1] - rt.cum[k]) * t, pt: { lat: q.lat + ey / ky, lng: q.lng + ex / kx }, s: k, d });
            }
            return out;
          };
          let best = null;
          for (const u of by(x)) for (const v of by(y)) if (v.at > u.at && (!best || v.at - u.at < best.total)) best = { u, v, total: v.at - u.at };
          if (!best || best.total > straight * 1.5 + 120) return null;
          const path = [best.u.pt, ...P.slice(best.u.s + 1, best.v.s + 1), best.v.pt];
          const miss = Math.max(best.u.d, best.v.d);
          return { path, total: best.total, miss, desc: rt.desc, x, y, score: miss + 100 * overlapClosed(path) };
        };
        const ask = async withHeading => {
          const [fw, bw] = await Promise.all([G.routes(A, B, withHeading ? { heading: G.heading(A, B) } : {}).catch(() => []),
            G.routes(B, A, withHeading ? { heading: G.heading(B, A) } : {}).catch(() => [])]);
          return [fw[0] && part(fw[0], A, B), bw[0] && part(bw[0], B, A)].filter(Boolean);
        };
        let cands = await ask(true);
        if (!cands.length) cands = await ask(false); // the roads' own way of snapping, if facing the way found nothing
        cands.sort((x, y) => x.score - y.score);
        const r = cands[0];
        if (!r) { // no road joins the two clicks directly: nothing is drawn off the road
          Object.assign(d, { path: [], road: null }); drawDraft(); render();
          showPick(null);
          SH.notify({ app: 'SAARTHI', title: 'No road between those two points', body: 'Zoom in and click on the road itself, at both ends of the stretch on one road.', kind: 'warn', ms: 7000, sound: false });
          return;
        }
        d.path = G.thin(onClicks(r.path, r.x, r.y), 80);
        d.len = r.total;
        via = r.desc ? r.desc.split('/')[0].trim() : null; // the road driven between the two clicks
      } catch (e) { // no answer about the roads: nothing is drawn rather than a line that may leave the road
        Object.assign(d, { path: [], road: null }); drawDraft(); render(); showPick(null);
        SH.notify({ app: 'SAARTHI', title: 'Could not find the road', body: 'Try picking it again.', kind: 'warn', ms: 6000, sound: false });
        return;
      }
    }
    await nameDraft(d, via);
  }

  // ------------------------------------------------------------------ close a road: the advisory
  const draft = { path: [], road: null, near: null, reason: 'waterlogging', mins: 60, title: '', body: '', fromReport: null, edited: false };
  function redraft() {
    if (draft.edited) return;
    const why = (REASONS.find(r => r[0] === draft.reason) || [, 'Closure'])[1];
    const until = draft.mins ? ` until about ${clock(Date.now() + draft.mins * 60e3)}` : '';
    draft.title = `${draft.road || 'Road'} closed`.slice(0, 70);
    draft.body = `${why}: ${draft.road || 'the road'}${draft.near ? ` near ${draft.near}` : ''} is closed${until}. Use another way; SAARTHI suggests one if it is on your route.`.slice(0, 400);
  }
  function reach(path) { // who would get it now: citizens whose route uses it, those within 500 m, and the officers
    const cs = citizens(); let route = 0, near = 0;
    for (const c of cs) {
      if (c.route && c.route.length > 1 && G.hits({ path: c.route, cum: c.route.map((_, i) => i) }, path) != null) route++;
      else if (c.lat != null && G.near({ lat: c.lat, lng: c.lng }, path) <= 500) near++;
    }
    return { route, near, officers: officers().length };
  }
  function sendAdvisory() {
    if (!draft.path.length) return;
    const advId = `adv-${Date.now().toString(36)}`, until = draft.mins ? Date.now() + draft.mins * 60e3 : null;
    const fr = draft.fromReport ? reports.get(draft.fromReport) : null;
    HUB.send('advisory', { advId, area: me.area, kind: draft.reason, title: $('#d-title').value.trim() || draft.title, body: $('#d-body').value.trim() || draft.body,
      where: draft.road, path: draft.path, until, reportBy: fr ? fr.msg.name : undefined, reportId: fr ? fr.msg.reportId : undefined });
    if (fr) HUB.send('report-update', { reportId: fr.msg.reportId, to: fr.msg.from, text: `The control room closed ${draft.road} and sent an advisory to drivers. Thank you for reporting.` });
    log(`Closed ${draft.road} (${(REASONS.find(r => r[0] === draft.reason) || [, ''])[1]})${until ? ` until ${clock(until)}` : ''}; advisory sent`);
    Object.assign(draft, { path: [], road: null, near: null, title: '', body: '', fromReport: null, edited: false });
    drawDraft(); tab = 'live'; tabs(); render();
  }
  function extendAdv(a, mins) { // a new advisory replaces it with the later time
    const until = Math.max(Date.now(), a.msg.until || Date.now()) + mins * 60e3;
    HUB.send('advisory-clear', { advId: a.msg.advId, area: me.area, text: `${a.msg.where}: closed longer, until ${clock(until)}.`, replaced: true });
    const nm = Object.assign({}, a.msg, { advId: `adv-${Date.now().toString(36)}`, until, replaces: a.msg.advId, body: a.msg.body.replace(/until about \d\d:\d\d/, `until about ${clock(until)}`) });
    for (const k of ['id', 'at', 'type', 'from', 'role', 'name']) delete nm[k];
    HUB.send('advisory', nm);
    log(`${a.msg.where}: closed ${mins} min longer, until ${clock(until)}`);
    return until;
  }
  function reopen(a, text) {
    if (a.cleared) return;
    HUB.send('advisory-clear', { advId: a.msg.advId, area: me.area, text: text || `${a.msg.where}: open again (cleared ${clock()}).` });
  }
  setInterval(() => { for (const a of advs.values()) if (!a.cleared && a.msg.until && a.msg.until < Date.now() && a.msg.from === me.id) { reopen(a, `${a.msg.where}: open again (${clock()}).`); log(`${a.msg.where} reopened (time up)`); } }, 10000);

  HUB.on('advisory', m => { if (m.area !== me.area || advs.has(m.advId)) return; advs.set(m.advId, { msg: m, rec: new Map(), cleared: false }); drawClosures(); stats(); render(); });
  HUB.on('advisory-clear', m => { const a = advs.get(m.advId); if (!a) return; a.cleared = true; a.clearText = m.text; drawClosures(); stats(); render(); });
  HUB.on('receipt', m => {
    const a = advs.get(m.advId); if (!a) return;
    const prev = a.rec.get(m.from) || {};
    a.rec.set(m.from, { name: m.name, role: m.role, where: m.where || prev.where, seen: prev.seen || !!m.seen, choice: m.choice || prev.choice });
    if (m.choice && !m.carried) log(`${m.name} ${m.choice === 'reroute' ? 'took the way round' : 'kept the route'} (${a.msg.where})`);
    render();
  });

  // ------------------------------------------------------------------ reports and officers' tasks
  function reportIn(m, live) {
    if (m.area !== me.area || reports.has(m.reportId)) return;
    reports.set(m.reportId, { msg: m, status: 'new' });
    if (live) {
      SH.notify({ app: `SAARTHI · ${m.role === 'police' ? 'Officer' : 'Citizen'} report`, title: `${KIND[m.kind] || m.kind}: ${m.where}`, body: `${m.name}${m.typed ? ` (reported from ${G.km(m.away)} away)` : ''}${m.note ? ` · ${m.note}` : ''}`, kind: 'warn', ms: 10000,
        onOpen: () => { if (map && m.lat != null) { map.panTo({ lat: m.lat, lng: m.lng }); map.setZoom(17); } if (tab !== 'live') { tab = 'live'; tabs(); render(); } } });
      log(`Report from ${m.name}: ${KIND[m.kind] || m.kind} at ${m.where}`);
    }
    drawReports(); stats(); render();
  }
  HUB.on('report', m => reportIn(m, true));
  function sendOfficer(r) {
    const os = officers().filter(o => o.lat != null);
    if (!os.length) { SH.notify({ app: 'SAARTHI', title: 'No officer online in the area', body: 'Log in an officer in the police app.', kind: 'warn', ms: 6000 }); return; }
    const free = os.filter(o => !o.status || o.status === 'free'), pool = free.length ? free : os;
    const o = pool.sort((x, y) => G.dist(x, r.msg) - G.dist(y, r.msg))[0];
    const m = HUB.send('task', { taskId: `task-${Date.now().toString(36)}`, to: o.from, toName: o.name, title: KIND[r.msg.kind] || r.msg.kind, where: r.msg.where,
      lat: r.msg.lat, lng: r.msg.lng, note: r.msg.note || `Reported by ${r.msg.name}`, reportId: r.msg.reportId });
    tasks.set(m.taskId, { msg: m, status: 'sent' });
    r.task = m.taskId; r.status = 'officer';
    HUB.send('report-update', { reportId: r.msg.reportId, to: r.msg.from, text: `${o.name} is being sent to ${r.msg.where}.` });
    log(`Sent ${o.name} to ${r.msg.where} (${G.km(G.dist(o, r.msg))} away)`);
    render();
  }
  HUB.on('task-status', m => {
    const t = tasks.get(m.taskId); if (!t) return;
    if (t.status === m.status && !m.note) return; // the same status again (e.g. arrived by GPS, then pressed): once is enough
    t.status = m.status; if (m.note) t.note = m.note;
    const r = t.msg.reportId ? reports.get(t.msg.reportId) : null;
    const word = { accepted: 'accepted the task', arrived: 'is on scene', cleared: 'cleared it', declined: 'declined the task' }[m.status] || m.status;
    log(`${t.msg.toName} ${word}: ${t.msg.where}${m.note && m.status !== 'accepted' ? ` (${m.note})` : ''}`);
    if (r && m.status === 'cleared') { r.status = 'cleared'; HUB.send('report-update', { reportId: r.msg.reportId, to: r.msg.from, text: `${t.msg.toName} cleared it: ${r.msg.where} is open.` }); }
    if (r && m.status === 'arrived') HUB.send('report-update', { reportId: r.msg.reportId, to: r.msg.from, text: `${t.msg.toName} is at ${r.msg.where} now.` });
    drawReports(); stats(); render();
  });
  function draftFromReport(r) {
    Object.assign(draft, { path: r.msg.lat != null ? [{ lat: r.msg.lat, lng: r.msg.lng }] : [], road: r.msg.where, near: null, reason: REASONS.some(x => x[0] === r.msg.kind) ? r.msg.kind : 'other', fromReport: r.msg.reportId, edited: false, mins: 60 });
    redraft(); tab = 'close'; tabs(); drawDraft(); render();
    if (map && r.msg.lat != null) { map.panTo({ lat: r.msg.lat, lng: r.msg.lng }); map.setZoom(17); }
  }

  // ------------------------------------------------------------------ signals: officers ask for a green
  // SAARTHI Live has no link to the signal controllers: the controller approves here and the officer is told; the
  // signal itself is switched by the signal room (or the officer at the junction), as today.
  const sigReqs = new Map(); // reqId -> { msg, reply }
  HUB.on('signal-request', m => {
    if (m.area !== me.area || sigReqs.has(m.reqId)) return;
    sigReqs.set(m.reqId, { msg: m, reply: null });
    SH.notify({ app: 'SAARTHI · Officer request', title: `Green on ${m.road} for ${m.mins} min`, body: `${m.name} at ${m.sigName}: ${m.why}.`, kind: 'warn', ms: 15000,
      actions: [{ label: 'Approve', fn: () => answerSig(sigReqs.get(m.reqId), true) }, { label: 'Decline', fn: () => answerSig(sigReqs.get(m.reqId), false) }] });
    log(`${m.name} asks for green on ${m.road} at ${m.sigName} (${m.mins} min, ${m.why.toLowerCase()})`);
    drawSignals(); render();
  });
  function answerSig(r, ok) {
    if (!r || r.reply) return;
    const until = Date.now() + r.msg.mins * 60e3;
    r.reply = HUB.send('signal-reply', { reqId: r.msg.reqId, to: r.msg.from, ok, until: ok ? until : null,
      note: ok ? '' : 'cross traffic too heavy right now',
      text: ok ? `Green on ${r.msg.road} at ${r.msg.sigName} until ${clock(until)}.` : `Not now at ${r.msg.sigName}: the cross traffic is too heavy. Ask again in a few minutes.` });
    log(`${ok ? 'Approved' : 'Declined'}: green on ${r.msg.road} at ${r.msg.sigName}${ok ? ` until ${clock(until)}` : ''}`);
    drawSignals(); render();
  }
  HUB.on('signal-reply', m => { for (const r of sigReqs.values()) if (r.msg.reqId === m.reqId && !r.reply) { r.reply = m; render(); } });
  function sendOfficerTo(where, lat, lng, title, note) {
    const os = officers().filter(o => o.lat != null);
    if (!os.length) { SH.notify({ app: 'SAARTHI', title: 'No officer online in the area', body: 'Log in an officer in the police app.', kind: 'warn', ms: 6000 }); return null; }
    const free = os.filter(o => !o.status || o.status === 'free'), pool = free.length ? free : os;
    const o = pool.sort((x, y) => G.dist(x, { lat, lng }) - G.dist(y, { lat, lng }))[0];
    const m = HUB.send('task', { taskId: `task-${Date.now().toString(36)}`, to: o.from, toName: o.name, title, where, lat, lng, note });
    tasks.set(m.taskId, { msg: m, status: 'sent' });
    log(`Sent ${o.name} to ${where} (${G.km(G.dist(o, { lat, lng }))} away): ${title.toLowerCase()}`);
    return m;
  }
  const sigTask = new Map(); // sigId -> taskId sent for a signal not working

  // ------------------------------------------------------------------ ambulance: its route, and a green at each signal
  const ambDraft = { from: null, fromName: '', to: null, q: '', found: null, rt: null, sigs: [], busy: false, corridor: true };
  // Green corridor: every signal on the ambulance's route is turned green just before it arrives (a wave along the
  // road), an officer holds the cross traffic at each signal, and drivers are asked to keep the road clear. On a
  // cleared road it moves at about the free-flow speed (Google's time with no traffic, +10% for slowing at junctions,
  // at most about 80 km/h): an estimate, since SAARTHI Live has no GPS from the ambulance.
  const corridorTime = rt => Math.min(rt.duration, Math.max(rt.statik * 1.1, rt.total / 22));
  const GREEN_BEFORE = 60, GREEN_AFTER = 20; // seconds of green before and after it passes each signal
  const ambs = []; // { id, advId, start, rt, sigs[{...signal, eta, asked, state}], to, fromName, done }
  async function ambPlan() {
    const d = ambDraft; d.rt = null; d.sigs = [];
    if (d.from && !d.to && !d.found) { // the hospitals near where it sets off
      try { d.found = await G.nearby('hospital', d.from); } catch (e) { d.found = []; }
    }
    if (d.from && d.to) {
      d.busy = true; render();
      try { const rs = await G.routes(d.from, d.to); d.rt = rs[0] || null; d.sigs = d.rt ? SG.along(d.rt, me.area) : []; } catch (e) { d.rt = null; }
      d.busy = false;
    }
    drawAmbDraft(); render();
  }
  function drawAmbDraft() {
    if (!map) return;
    marks.ambDraft.forEach(x => x.setMap(null)); marks.ambDraft = [];
    const d = ambDraft;
    if (d.from) marks.ambDraft.push(new gm.Marker({ map, position: d.from, icon: G.icon(window.google, 'dot', '#7c3aed'), clickable: false, zIndex: 45 }));
    if (d.to) marks.ambDraft.push(new gm.Marker({ map, position: d.to, icon: G.icon(window.google, 'flag', '#7c3aed'), clickable: false, zIndex: 45 }));
    if (d.rt) {
      marks.ambDraft.push(new gm.Polyline({ map, path: d.rt.path, strokeColor: '#7c3aed', strokeOpacity: 0.85, strokeWeight: 7, clickable: false, zIndex: 24 }));
      const b = new gm.LatLngBounds(); d.rt.path.forEach(q => b.extend(q)); map.fitBounds(b, 70);
    }
  }
  const ambDistAt = (rt, sec) => { // how far an ambulance gets in sec seconds at the live speed of each stretch
    let t = 0;
    for (const iv of rt.iv) { const dt = (iv.to - iv.from) / iv.ms; if (t + dt >= sec) return iv.from + (sec - t) * iv.ms; t += dt; }
    return rt.total;
  };
  function dispatchAmb() {
    const d = ambDraft; if (!d.rt) return;
    const now = Date.now(), id = `amb-${now.toString(36)}`, advId = `adv-${id}`, road = (d.rt.desc || d.fromName || 'the road').split('/')[0].trim();
    const cor = !!d.corridor, dur = cor ? corridorTime(d.rt) : d.rt.duration, end = now + dur * 1000;
    const sigs = d.sigs.map(x => Object.assign({}, x, { eta: cor ? x.atM / d.rt.total * dur : x.eta, asked: null, state: null, officer: null, officerId: null, taskId: null }));
    HUB.send('advisory', cor
      ? { advId, area: me.area, kind: 'ambulance', info: true, corridor: true, title: `Green corridor on ${road}: keep it clear`,
          body: `Until about ${clock(end)} the signals on ${road} turn green one after another for an ambulance going to ${d.to.name}. Take another road if you can; if you are on it, keep left and don't stop in junctions.`,
          where: road, path: G.thin(d.rt.path, 120), until: end + 120e3 }
      : { advId, area: me.area, kind: 'ambulance', info: true, title: `Ambulance coming on ${road}: keep left`,
          body: `An ambulance is on its way to ${d.to.name} along ${road}. If it comes up behind you, keep left and don't stop in junctions.`,
          where: road, path: G.thin(d.rt.path, 120), until: now + d.rt.duration * 1000 + 180e3 });
    if (cor) { // an officer at each signal (the nearest one within 2 km not already holding another), told the time to hold the cross traffic
      const used = new Set();
      sigs.forEach((sg, i) => {
        const o = officers().filter(q => q.lat != null && !used.has(q.from) && G.dist(q, sg) < 2000).sort((x, y) => G.dist(x, sg) - G.dist(y, sg))[0];
        if (!o) return;
        used.add(o.from);
        const pass = now + sg.eta * 1000;
        const m = HUB.send('task', { taskId: `task-${id}-${i}`, to: o.from, toName: o.name, title: `Green corridor at ${sg.name}`, where: sg.name, lat: sg.lat, lng: sg.lng, corridor: true,
          note: `Ambulance to ${d.to.name} passes about ${clock(pass)}. Turn it green for ${road} and hold the cross traffic from ${clock(pass - GREEN_BEFORE * 1000)} to ${clock(pass + GREEN_AFTER * 1000)}.` });
        tasks.set(m.taskId, { msg: m, status: 'sent' });
        Object.assign(sg, { officer: o.name, officerId: o.from, taskId: m.taskId });
      });
    }
    ambs.push({ id, advId, start: now, rt: d.rt, dur, corridor: cor, saves: d.rt.duration - dur, to: d.to, fromName: d.fromName, road, sigs, done: false });
    const manned = sigs.filter(x => x.officer).length;
    log(cor ? `Green corridor to ${d.to.name}: about ${G.mins(dur)} (${G.mins(d.rt.duration)} in normal traffic), ${sigs.length} signal${sigs.length === 1 ? '' : 's'}, ${manned} with an officer`
      : `Ambulance dispatched to ${d.to.name}: ${G.mins(d.rt.duration)} in live traffic, ${d.sigs.length} signal${d.sigs.length === 1 ? '' : 's'} on the way`);
    Object.assign(ambDraft, { from: null, fromName: '', to: null, q: '', found: null, rt: null, sigs: [], corridor: true });
    drawAmbDraft(); tab = 'live'; tabs(); render();
  }
  // the corridor on the map: the road still ahead of the ambulance in green, and each signal on it: green while its
  // green is on (from a minute before the ambulance until 20 s after), amber when it comes next, grey once passed
  function drawCorridor(a, dd, el) {
    let c = marks.cor.get(a.id);
    if (!c) {
      c = { edge: new gm.Polyline({ map, strokeColor: '#ffffff', strokeOpacity: 1, strokeWeight: 14, clickable: false, zIndex: 22 }), line: new gm.Polyline({ map, strokeColor: '#15803d', strokeOpacity: 1, strokeWeight: 8, clickable: false, zIndex: 23,
        icons: [{ icon: { path: 'M 0,-1 0,1', strokeColor: '#ffffff', strokeOpacity: 1, scale: 2 }, offset: '0', repeat: '18px' }] }), sigs: a.sigs.map(sg => new gm.Marker({ map, position: sg, zIndex: 47, title: sg.name })) };
      marks.cor.set(a.id, c);
    }
    const left = G.ahead(a.rt, dd); c.line.setPath(left); c.edge.setPath(left);
    a.sigs.forEach((sg, i) => {
      const left = sg.eta - el, on = left <= GREEN_BEFORE && left >= -GREEN_AFTER, past = left < -GREEN_AFTER;
      const col = past ? '#9ca3af' : on ? '#16a34a' : '#f59e0b';
      if (c.sigs[i].col !== col) { c.sigs[i].col = col; c.sigs[i].setIcon({ path: window.google.maps.SymbolPath.CIRCLE, scale: on ? 9 : 7, fillColor: col, fillOpacity: 1, strokeColor: '#fff', strokeWeight: 3 }); }
    });
  }
  function ambLight(a, sg, green) {
    if (sg.state) return;
    sg.state = green ? 'green' : 'left';
    log(`Ambulance · ${sg.name}: ${green ? 'turned green' : 'left on normal'}`);
    render();
  }
  setInterval(() => {
    const now = Date.now();
    for (const a of ambs) {
      if (a.done) continue;
      const el = (now - a.start) / 1000;
      // where it is (estimated from Google's live traffic speeds: SAARTHI Live has no GPS from the ambulance)
      if (map) {
        let mk = marks.amb.get(a.id);
        if (!mk) { mk = new gm.Marker({ map, zIndex: 48, title: `Ambulance to ${a.to.name} (estimated position)` }); marks.amb.set(a.id, mk); }
        const dd = a.corridor ? Math.min(a.rt.total, el / a.dur * a.rt.total) : ambDistAt(a.rt, el);
        const p = G.at(a.rt, dd); mk.setPosition(p); mk.setIcon(G.icon(window.google, 'car', '#7c3aed', p.heading || 0));
        if (a.corridor) drawCorridor(a, dd, el);
      }
      for (const sg of a.sigs) {
        const left = sg.eta - el;
        if (!sg.asked && left <= (a.corridor ? GREEN_BEFORE : 75)) {
          sg.asked = now;
          const inText = left > 30 ? `${Math.round(left / 10) * 10} s` : 'a few seconds';
          SH.notify({ app: a.corridor ? 'SAARTHI · Green corridor' : 'SAARTHI · Ambulance', title: `Turn ${sg.name} green${a.corridor ? ' now' : ''}`,
            body: `The ambulance to ${a.to.name} reaches it in about ${inText}${a.corridor ? `${sg.officer ? `. ${sg.officer} is holding the cross traffic.` : '. No officer there: switch it from the signal controller.'}` : ' (from live traffic).'}`, kind: 'crit', ms: 30000,
            actions: [{ label: 'Turned it green', fn: () => ambLight(a, sg, true) }, { label: 'Leave it', fn: () => ambLight(a, sg, false) }] });
          for (const o of officers()) if (o.lat != null && (o.from === sg.officerId || G.dist(o, sg) < 400)) HUB.send('amb-signal', { to: o.from, sigName: sg.name, inText, road: a.road, hospital: a.to.name, corridor: !!a.corridor });
          render();
        }
        if (!sg.state && left < -(a.corridor ? GREEN_AFTER : 30)) { sg.state = 'missed'; log(`Ambulance passed ${sg.name} (no answer)`); render(); }
      }
      if (el > a.dur + 30) {
        a.done = true;
        HUB.send('advisory-clear', { advId: a.advId, area: me.area, text: a.corridor ? `The green corridor on ${a.road} is over: the ambulance has reached ${a.to.name}. Signals are back to normal.` : `The ambulance has reached ${a.to.name}.` });
        const mk = marks.amb.get(a.id); if (mk) { mk.setMap(null); marks.amb.delete(a.id); }
        const c = marks.cor.get(a.id); if (c) { c.line.setMap(null); c.edge.setMap(null); c.sigs.forEach(x => x.setMap(null)); marks.cor.delete(a.id); }
        if (a.corridor) for (const sg of a.sigs) if (sg.taskId) { const t = tasks.get(sg.taskId); if (t && t.status !== 'done') { t.status = 'done'; HUB.send('task-status', { taskId: sg.taskId, status: 'done', note: 'corridor over' }); } }
        log(`Ambulance reached ${a.to.name} (estimated)`); render();
      }
    }
  }, 2000);

  // ------------------------------------------------------------------ planned events: notices days ahead
  // A protest / rally: notice 10 days before and a reminder 1 day before; a VIP movement or a big event: 1 day before.
  // Each at 08:00 on its day (at once if that is already past; if several are due, only the latest). On the day, a
  // closing plan works like an advisory in the citizens' apps. Kept in this browser, so a reload keeps them.
  const NOTICE_DAYS = { protest: [10, 1], vip: [1], event: [1] }, DAY = 86400e3;
  const TYPE = { protest: 'Protest / rally', vip: 'VIP movement', event: 'Big event' };
  const PKEY = `saarthi-live-plans-${me.area}`;
  let plans = []; try { plans = JSON.parse(localStorage.getItem(PKEY) || '[]'); } catch (e) { plans = []; }
  const savePlans = () => { try { localStorage.setItem(PKEY, JSON.stringify(plans)); } catch (e) {} };
  const nrec = new Map(); // noticeId -> Map(user -> { role, seen })
  const midnight = ms => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };
  const fmtDay = ms => new Date(ms).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
  const fmtAt = ms => `${fmtDay(ms)}, ${clock(ms)}`;
  const whenText = start => { const d = Math.round((midnight(start) - midnight(Date.now())) / DAY); return d <= 0 ? `today (${fmtDay(start)})` : d === 1 ? `tomorrow (${fmtDay(start)})` : `on ${fmtDay(start)} (in ${d} days)`; };
  const daysText = d => (d === 1 ? '1 day before' : `${d} days before`);
  const ymd = ms => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const planDraft = { type: 'protest', name: '', path: [], road: null, near: null, day: ymd(Date.now() + 10 * DAY), from: '10:00', to: '12:00', lane: false };

  function notice(p) {
    if (p.custom) { // a plan from Plan ahead: the simulator's own notice, with the day filled in when it goes out
      const w = whenText(p.start), f = t => String(t || '').split('{when}').join(w);
      return { label: p.custom.label, title: f(p.custom.title), body: f(p.custom.body) };
    }
    const t = `${clock(p.start)}–${clock(p.end)}`, when = whenText(p.start), road = p.road || 'the road';
    if (p.type === 'protest') return { label: `${road} closed${p.name ? ` (${p.name})` : ''}`, title: `${road} closed ${when}, ${t}`,
      body: `${p.name ? `${p.name}: ` : 'A protest / rally: '}${road} will be closed in both directions ${when}, ${t}. Plan another way for that time; SAARTHI suggests one if your trip uses it.` };
    if (p.type === 'vip') return { label: `VIP movement on ${road}`, title: `VIP movement ${when}, ${t}: ${road}`,
      body: `${p.name ? `${p.name}: ` : ''}${p.lane ? `one lane of ${road} is reserved for the convoy` : `${road} is closed to the public while the convoys pass`} ${when}, ${t}. Expect short holds; plan another way if you can.` };
    return { label: `Big event${p.name ? `: ${p.name}` : ''} near ${road}`, title: `Big event ${when}, ${t}: heavy traffic near ${road}`,
      body: `${p.name || 'A big event'} ${when}, ${t}. Expect heavy traffic and parking restrictions near ${road}; leave early or take another way.` };
  }
  function planSteps(p) {
    const s = clock(p.start - 30 * 60e3), e = clock(p.end);
    return p.type === 'event'
      ? [{ when: 'Day before', what: 'Public notice to citizens and police of the area (SAARTHI).' }, { when: s, what: `Officers at the parking entries and crossings near ${p.road}; no parking on the main road.` }, { when: clock(p.start), what: 'Watch the live traffic in the console; send officers where it turns red.' }, { when: e, what: 'Clear the crowd traffic; open the parking exits.' }]
      : [{ when: p.type === 'protest' ? '10 days and 1 day before' : 'Day before', what: 'Public notice to citizens and police of the area (SAARTHI).' },
        { when: s, what: `Diversion signs and barricades at both ends of ${p.road}.` },
        { when: clock(p.start), what: `${p.type === 'vip' && p.lane ? 'Reserve one lane' : 'Close'} ${p.road}; SAARTHI sends drivers whose route uses it a way round at the start of their ride.` },
        { when: e, what: `Reopen ${p.road} once the road is clear.` }];
  }
  function schedule() {
    const d = planDraft;
    if (!d.path.length) return;
    const [y, mo, da] = d.day.split('-').map(Number), [h1, m1] = d.from.split(':').map(Number), [h2, m2] = d.to.split(':').map(Number);
    const start = new Date(y, mo - 1, da, h1, m1).getTime(); let end = new Date(y, mo - 1, da, h2, m2).getTime();
    if (end <= start) end += DAY;
    if (end < Date.now()) { SH.notify({ app: 'SAARTHI', title: 'That time is already past', body: 'Pick a later date or time.', kind: 'warn', ms: 5000 }); return; }
    const now = Date.now();
    const stages = (NOTICE_DAYS[d.type] || [1]).map(days => ({ days, due: midnight(start) - days * DAY + 8 * 3600e3 }));
    const due = stages.filter(s => s.due <= now); due.slice(0, -1).forEach(s => { s.skipped = true; });
    const p = { id: `plan-${me.id}-${now.toString(36)}`, type: d.type, name: d.name.trim(), road: d.road, path: d.path, lane: d.type === 'vip' && d.lane, start, end, stages, at: now };
    p.steps = planSteps(p);
    plans.push(p); savePlans();
    log(`Scheduled: ${TYPE[p.type]} on ${p.road}, ${fmtAt(start)}–${clock(end)}`);
    Object.assign(planDraft, { name: '', path: [], road: null }); drawDraft();
    checkNotices(); render();
  }
  function sendNotice(p, s, early) {
    const now = Date.now(), n = notice(p);
    const reminder = p.stages.length > 1 && s === p.stages[p.stages.length - 1] && p.stages.slice(0, -1).some(x => x.sent);
    const noticeId = `ntc-${p.id}-${s.days}-${now.toString(36)}`;
    HUB.send('plan-notice', { noticeId, planId: p.id, area: me.area, kind: p.type, kindName: TYPE[p.type], stage: reminder ? 'reminder' : 'notice', daysBefore: s.days,
      title: (reminder ? 'Reminder: ' : '') + n.title, body: n.body, label: n.label, path: p.path, start: p.start, end: p.end,
      plan: `${TYPE[p.type]}${p.name ? `: ${p.name}` : ''}`, actions: p.steps, closes: p.closes != null ? p.closes : p.type === 'protest' || (p.type === 'vip' && !p.lane) });
    Object.assign(s, { sent: now, noticeId, early: !!early });
    nrec.set(noticeId, new Map()); savePlans();
    log(`Public notice sent (${daysText(s.days)}): ${n.title}`);
    SH.notify({ app: 'SAARTHI', title: 'Public notice sent', body: `${n.title}. To ${citizens().length} citizen(s) and ${officers().length} officer(s) online now; anyone opening the app later gets it too.`, kind: 'ok', ms: 7000, sound: false });
    render();
  }
  function checkNotices() {
    const now = Date.now();
    for (const p of plans) {
      if (p.cancelled || p.end < now) continue;
      for (const s of p.stages) if (!s.sent && !s.skipped && s.due <= now) sendNotice(p, s, false);
    }
  }
  setInterval(checkNotices, 15000);
  function cancelPlan(p) {
    p.cancelled = true; savePlans();
    if (p.stages.some(s => s.sent)) HUB.send('plan-notice', { noticeId: `ntc-${p.id}-x-${Date.now().toString(36)}`, planId: p.id, area: me.area, kind: p.type, stage: 'cancelled',
      title: `Called off: ${TYPE[p.type].toLowerCase()} on ${p.road}, ${fmtDay(p.start)}`, body: 'The plan announced earlier is called off: roads stay open as usual.', label: p.road, path: [], start: p.start, end: p.end });
    log(`Cancelled: ${TYPE[p.type]} on ${p.road}`); render();
  }
  HUB.on('notice-receipt', m => {
    let r = nrec.get(m.noticeId);
    if (!r) { if (!plans.some(p => p.stages.some(s => s.noticeId === m.noticeId))) return; r = new Map(); nrec.set(m.noticeId, r); }
    const prev = r.get(m.from) || {};
    r.set(m.from, { role: m.role, seen: prev.seen || !!m.seen });
    if (tab === 'plan') render();
  });
  // on the day: a closing plan shows as a closed road here too (its notice already reaches the apps)
  function planOnNow() { const now = Date.now(); return plans.filter(p => !p.cancelled && p.start <= now && now <= p.end && (p.closes != null ? p.closes : p.type === 'protest' || (p.type === 'vip' && !p.lane))); }
  // a plan made elsewhere (Plan ahead): { type, name, road, path, start, end, steps, closes, custom: { label, title, body } }
  function addPlan(o) {
    const now = Date.now();
    if (o.end < now) { SH.notify({ app: 'SAARTHI', title: 'That time is already past', body: 'Pick a later date.', kind: 'warn', ms: 5000 }); return null; }
    const stages = (NOTICE_DAYS[o.type] || [1]).map(days => ({ days, due: midnight(o.start) - days * DAY + 8 * 3600e3 }));
    stages.filter(x => x.due <= now).slice(0, -1).forEach(x => { x.skipped = true; });
    const p = Object.assign({ id: `plan-${me.id}-${now.toString(36)}`, stages, at: now, lane: false }, o);
    plans.push(p); savePlans();
    log(`Scheduled (from Plan ahead): ${TYPE[p.type]} · ${p.road}, ${fmtAt(p.start)}–${clock(p.end)}`);
    checkNotices();
    return p;
  }

  // ------------------------------------------------------------------ the side panel
  function tabs() { document.querySelectorAll('#k-tabs button').forEach(b => b.classList.toggle('on', b.dataset.t === tab)); }
  document.querySelectorAll('#k-tabs button').forEach(b => b.addEventListener('click', () => { tab = b.dataset.t; tabs(); render(); simLayer(); }));
  const simLayer = () => { if (window.SAARTHI_PLANAHEAD) window.SAARTHI_PLANAHEAD.show(tab === 'sim'); };

  function peopleHTML() {
    const cs = citizens(), os = officers();
    return `<h3>Online now</h3><ul class="feed people">${os.map(o => `<li class="officer"><div class="h"><span>Traffic police</span><span>${o.gps ? 'GPS' : 'demo'}</span></div><b>${esc(o.name)}</b><p>${!o.status || o.status === 'free' ? 'Free' : o.status === 'accepted' ? 'On the way to a task' : o.status === 'arrived' ? 'On scene' : esc(o.status)}${o.detail ? ` · ${esc(o.detail)}` : ''}</p></li>`).join('')}
      ${cs.map(c => `<li><div class="h"><span>Citizen</span><span>${c.gps ? 'GPS' : 'demo drive'}</span></div><b>${esc(c.name)}</b><p>${c.onTrip ? `On a trip to ${esc(c.to || '')}${c.eta ? ` · ${G.mins(c.eta)} to go` : ''}${c.speed ? ` · ${c.speed} km/h` : ''}` : 'Not on a trip'}</p></li>`).join('')}
      ${!cs.length && !os.length ? '<li class="empty">Nobody online in this area yet. Log in a citizen and an officer in other tabs or on phones.</li>' : ''}</ul>`;
  }
  function renderPeopleOnly() { const el = $('#k-people'); if (el) el.innerHTML = peopleHTML(); }

  function render() {
    const el = $('#k-body');
    if (tab === 'live') {
      const open = [...reports.values()].filter(r => !r.dismissed && r.status !== 'cleared').sort((a, b) => b.msg.at - a.msg.at);
      const out = [...advs.values()].sort((a, b) => (a.cleared - b.cleared) || b.msg.at - a.msg.at).slice(0, 8);
      const today = planOnNow();
      const reqs = [...sigReqs.values()].filter(r => !r.reply).sort((a, b) => b.msg.at - a.msg.at);
      const bad = SG.list(me.area).filter(x => (x.status === 'broken' || x.status === 'flashing'));
      const activeAmb = ambs.filter(a => !a.done);
      const nAtt = open.length + reqs.length + bad.length;
      el.innerHTML = (activeAmb.length ? `<h3>Ambulance on the way</h3><ul class="feed">${activeAmb.map(a => `<li class="mine amb${a.corridor ? ' cor' : ''}"><div class="h"><span>${a.corridor ? 'Green corridor · ' : ''}To ${esc(a.to.name)}</span><span>arrives ~${clock(a.start + a.dur * 1000)}</span></div>
          <b>Via ${esc(a.road)} · ${G.km(a.rt.total)}${a.corridor && a.saves >= 30 ? ` · about ${G.mins(a.saves)} faster than in normal traffic` : ''}</b>
          ${a.sigs.length ? `<ol class="amb-sigs">${a.sigs.map((x, i) => `<li><span>${esc(x.name)} <small>~${clock(a.start + x.eta * 1000)}${a.corridor ? ` · ${x.officer ? `officer: ${esc(x.officer)}` : 'no officer'}` : ''}</small></span>${x.state ? `<em class="${x.state}">${x.state === 'green' ? 'Turned green' : x.state === 'left' ? 'Left on normal' : 'Passed, no answer'}</em>` : x.asked ? `<span class="acts"><button class="btn btn-sm btn-primary" data-amb="${esc(a.id)}|${i}|1">Turned it green</button><button class="btn btn-sm btn-ghost" data-amb="${esc(a.id)}|${i}|0">Leave it</button></span>` : '<em>coming up</em>'}</li>`).join('')}</ol>` : '<p>No signal on its route (OpenStreetMap).</p>'}
          <p class="muted2">${a.corridor ? 'Position on the map is estimated (a cleared road, close to free-flow speed). Drivers whose route uses this road were asked to keep it clear or take a way round.' : "Position on the map is estimated from Google's live traffic. Drivers on its route were told to keep left."}</p></li>`).join('')}</ul>` : '')
        + `<h3>Needs attention ${nAtt ? `<span class="qn">${nAtt}</span>` : ''}</h3><ul class="feed">${reqs.map(r => `<li class="mine" data-sq="${esc(r.msg.reqId)}"><div class="h"><span>Officer · ${esc(r.msg.name)}</span><span>${clock(r.msg.at)}</span></div>
            <b>Green on ${esc(r.msg.road)} for ${r.msg.mins} min</b><p>At ${esc(r.msg.sigName)}: ${esc(r.msg.why.toLowerCase())}${r.msg.inferred ? ' · likely signal, not in OpenStreetMap yet' : ''}</p>
            <div class="acts"><button class="btn btn-sm btn-primary" data-a="ok">Approve</button><button class="btn btn-sm btn-ghost" data-a="no">Decline</button><button class="btn btn-sm btn-ghost" data-a="map">Show</button></div></li>`).join('')}
          ${bad.map(x => { const t = sigTask.get(x.id) && tasks.get(sigTask.get(x.id)); return `<li class="mine" data-bad="${esc(x.id)}"><div class="h"><span>Signal survey · ${esc(x.checkedBy || '')}</span><span>${x.checkedAt ? clock(x.checkedAt) : ''}</span></div>
            <b>Signal ${esc(SG.STATUS[x.status].toLowerCase())}: ${esc(x.name)}</b>${t ? `<p>${esc(t.msg.toName)}: ${t.status === 'sent' ? 'task sent' : t.status === 'accepted' ? 'on the way' : t.status === 'arrived' ? 'managing traffic there' : esc(t.status)}</p>` : '<p>Traffic there needs an officer until it is repaired.</p>'}
            <div class="acts">${t && t.status !== 'declined' ? '' : '<button class="btn btn-sm btn-primary" data-a="officer">Send nearest officer</button>'}<button class="btn btn-sm btn-ghost" data-a="map">Show</button></div></li>`; }).join('')}
          ${open.length ? open.map((r, ri) => {
          const t = r.task ? tasks.get(r.task) : null;
          return `<li class="mine" data-r="${esc(r.msg.reportId)}"><div class="h"><span>${r.msg.role === 'police' ? 'Officer' : 'Citizen'} · ${esc(r.msg.name)}</span><span>${clock(r.msg.at)}</span></div>
            <b>${esc(KIND[r.msg.kind] || r.msg.kind)}: ${esc(r.msg.where)}</b>${ri < 4 && r.msg.lat != null ? `<div data-snap="${esc(r.msg.reportId)}"></div>` : ''}${r.msg.note ? `<p>${esc(r.msg.note)}</p>` : ''}${r.msg.typed ? `<p class="muted2">Place typed by the officer, ${G.km(r.msg.away)} from where they are; the pin is at that place.</p>` : ''}
            ${t ? `<p><b style="display:inline;font-size:13px">${esc(t.msg.toName)}</b>: ${t.status === 'sent' ? 'task sent' : t.status === 'accepted' ? `on the way${t.note ? ` (${esc(t.note.replace(/^On the way: /, ''))})` : ''}` : t.status === 'arrived' ? 'on scene' : esc(t.status)}</p>` : ''}
            <div class="acts">${t && t.status !== 'declined' ? '' : '<button class="btn btn-sm btn-primary" data-a="officer">Send nearest officer</button>'}<button class="btn btn-sm" data-a="adv">Close road + advisory</button><button class="btn btn-sm btn-ghost" data-a="map">Show</button><button class="btn btn-sm btn-ghost" data-a="x">Dismiss</button></div></li>`;
        }).join('') : nAtt ? '' : '<li class="empty">Nothing waiting. Reports from citizens and officers, their green requests and signals not working appear here.</li>'}</ul>
        ${window.SAARTHI_FEEDS ? window.SAARTHI_FEEDS.html() : ''}
        ${today.length ? `<h3>Planned closures on now</h3><ul class="feed">${today.map(p => `<li class="mine"><div class="h"><span>${TYPE[p.type]}</span><span>until ${clock(p.end)}</span></div><b>${esc(p.road)}</b><p>Citizens whose route uses it get the way round at the start of the ride.</p></li>`).join('')}</ul>` : ''}
        <h3>Roads closed and advisories</h3><ul class="feed">${out.length ? out.map(a => {
          const rec = [...a.rec.values()], cit = rec.filter(x => x.role === 'citizen'), route = cit.filter(x => x.where === 'on-route').length;
          return `<li class="${a.cleared ? 'done' : 'mine'}" data-adv="${esc(a.msg.advId)}"><div class="h"><span>${esc(a.msg.name || '')} · ${clock(a.msg.at)}</span><span>${a.cleared ? 'open again' : a.msg.until ? `until ${clock(a.msg.until)}` : 'until reopened'}</span></div>
            <b>${esc(a.msg.title)}</b>
            <div class="who-list">${cit.length ? `<b style="display:inline;font-size:12.5px">${cit.length}</b> citizen${cit.length === 1 ? '' : 's'} got it${route ? ` (${route} whose trip goes through it, told at the start of the ride)` : ''} · <b style="display:inline;font-size:12.5px">${cit.filter(x => x.seen).length}</b> opened · <b style="display:inline;font-size:12.5px">${cit.filter(x => x.choice === 'reroute').length}</b> took the way round`
              : 'No citizen yet: a trip whose route uses it gets it at the start of the ride; anyone else within 500 m.'}
              ${cit.length ? `<br>${cit.map(x => `${esc(x.name)}: ${x.choice === 'reroute' ? 'way round' : x.choice === 'keep' ? 'kept route' : x.seen ? 'opened' : 'delivered'}${x.where === 'on-route' ? ' (trip goes through it)' : ''}`).join(' · ')}` : ''}
              ${rec.some(x => x.role === 'police') ? `<br>Officers: ${rec.filter(x => x.role === 'police').map(x => esc(x.name)).join(', ')}` : ''}</div>
            ${a.cleared || a.msg.from !== me.id || a.msg.info ? '' : '<div class="acts"><button class="btn btn-sm" data-a="more">+30 min</button><button class="btn btn-sm btn-ghost" data-a="open">Reopen now</button></div>'}</li>`;
        }).join('') : '<li class="empty">No road closed. Use <b>Close a road</b>, or <b>Close road + advisory</b> on a report.</li>'}</ul>
        <div id="k-people">${peopleHTML()}</div>
        <h3>Log</h3><ul class="act-log">${logs.length ? logs.slice(0, 20).map(l => `<li><time>${clock(l.at)}</time>${esc(l.text)}</li>`).join('') : '<li>Nothing yet.</li>'}</ul>`;
      if (window.SAARTHI_FEEDS) window.SAARTHI_FEEDS.bind(el);
      placeSnaps(el);
      el.querySelectorAll('li[data-r]').forEach(li => {
        const r = reports.get(li.dataset.r);
        li.querySelectorAll('button[data-a]').forEach(b => b.addEventListener('click', () => {
          const a = b.dataset.a;
          if (a === 'officer') sendOfficer(r);
          else if (a === 'adv') draftFromReport(r);
          else if (a === 'map') { if (map && r.msg.lat != null) { map.panTo({ lat: r.msg.lat, lng: r.msg.lng }); map.setZoom(17); } }
          else { r.dismissed = true; HUB.send('report-update', { reportId: r.msg.reportId, to: r.msg.from, text: 'The control room has looked at it. Thank you.' }); drawReports(); stats(); render(); }
        }));
      });
      el.querySelectorAll('li[data-sq]').forEach(li => {
        const r = sigReqs.get(li.dataset.sq);
        li.querySelectorAll('button[data-a]').forEach(b => b.addEventListener('click', () => {
          if (b.dataset.a === 'map') { if (map) { map.panTo({ lat: r.msg.lat, lng: r.msg.lng }); map.setZoom(18); } }
          else answerSig(r, b.dataset.a === 'ok');
        }));
      });
      el.querySelectorAll('li[data-bad]').forEach(li => {
        const x = SG.list(me.area).find(q => q.id === li.dataset.bad);
        li.querySelectorAll('button[data-a]').forEach(b => b.addEventListener('click', () => {
          if (b.dataset.a === 'map') { if (map) { map.panTo(x); map.setZoom(18); } return; }
          const m = sendOfficerTo(x.name, x.lat, x.lng, 'Signal not working', `Manage the traffic by hand until it is repaired (${SG.STATUS[x.status].toLowerCase()}).`);
          if (m) { sigTask.set(x.id, m.taskId); render(); }
        }));
      });
      el.querySelectorAll('button[data-amb]').forEach(b => b.addEventListener('click', () => {
        const [id, i, g] = b.dataset.amb.split('|'), a = ambs.find(q => q.id === id);
        if (a) ambLight(a, a.sigs[+i], g === '1');
      }));
      el.querySelectorAll('li[data-adv]').forEach(li => {
        const a = advs.get(li.dataset.adv);
        li.querySelectorAll('button[data-a]').forEach(b => b.addEventListener('click', () => {
          if (b.dataset.a === 'open') { reopen(a); log(`${a.msg.where} reopened`); }
          else extendAdv(a, 30);
        }));
      });
    } else if (tab === 'close') {
      const d = draft, r = d.path.length ? reach(d.path) : null;
      el.innerHTML = `<h3>Close a road and tell drivers</h3>
        <p class="hint">Pick the stretch on the map: click dots along the road in order (more dots on bends), then Done. Drag a dot to adjust it. Drivers whose route uses it are told as their ride starts, with a way round in live traffic.</p>
        <div class="roadbox">${d.path.length ? `<b>${esc(d.road || '…')}</b>${d.path.length > 1 ? `${d.len ? `${G.km(d.len)} stretch` : 'Stretch'} picked on the map` : 'One point (35 m around it)'}${d.near ? ` · near ${esc(d.near)}` : ''}` : '<span class="muted2">No road picked yet.</span>'}</div>
        <div class="btnrow" style="margin-bottom:12px"><button class="btn btn-sm${d.path.length ? '' : ' btn-primary'}" id="d-pick">${d.path.length ? 'Pick again' : 'Pick the road on the map'}</button>${d.path.length ? '<button class="btn btn-sm btn-ghost" id="d-clear">Clear</button>' : ''}</div>
        <div class="row2"><label>Reason<select id="d-why">${REASONS.map(([k, t]) => `<option value="${k}"${k === d.reason ? ' selected' : ''}>${t}</option>`).join('')}</select></label>
          <label>For<select id="d-mins">${[[30, '30 min'], [60, '1 hour'], [120, '2 hours'], [240, '4 hours'], [0, 'Until I reopen it']].map(([v, t]) => `<option value="${v}"${v === d.mins ? ' selected' : ''}>${t}</option>`).join('')}</select></label></div>
        <label>Title<input id="d-title" maxlength="70" value="${esc(d.title)}"></label>
        <label>Message to drivers<textarea id="d-body" rows="4" maxlength="400">${esc(d.body)}</textarea></label>
        ${r ? `<div class="reach">Goes now to <b>${r.route}</b> citizen${r.route === 1 ? '' : 's'} whose trip uses it, <b>${r.near}</b> within 500 m, and <b>${r.officers}</b> officer${r.officers === 1 ? '' : 's'} of the area. Anyone starting a trip through it later gets it at the start of the ride.</div>` : ''}
        <button class="btn btn-primary" id="d-send"${d.path.length ? '' : ' disabled'}>Close the road and send</button>`;
      $('#d-pick').addEventListener('click', () => startPick('close'));
      const c = $('#d-clear'); if (c) c.addEventListener('click', () => { Object.assign(draft, { path: [], road: null, fromReport: null, edited: false, title: '', body: '' }); drawDraft(); render(); });
      $('#d-why').addEventListener('change', e => { d.reason = e.target.value; redraft(); render(); });
      $('#d-mins').addEventListener('change', e => { d.mins = +e.target.value; redraft(); render(); });
      $('#d-title').addEventListener('input', e => { d.title = e.target.value; d.edited = true; });
      $('#d-body').addEventListener('input', e => { d.body = e.target.value; d.edited = true; });
      $('#d-send').addEventListener('click', sendAdvisory);
    } else if (tab === 'sim') {
      if (window.SAARTHI_PLANAHEAD) window.SAARTHI_PLANAHEAD.render(el);
    } else if (tab === 'amb') {
      const d = ambDraft;
      el.innerHTML = `<h3>Ambulance</h3>
        <p class="hint">Where it sets off and the hospital. Google gives the fastest route in live traffic; the signals on it come from OpenStreetMap. Drivers whose route uses it are told to keep left, and a minute before each signal SAARTHI asks you to turn it green and alerts the officers near it.</p>
        <label class="chk"><input type="checkbox" id="a-cor"${d.corridor ? ' checked' : ''}> <span><b>Green corridor</b>: every signal on the route turns green in turn, a minute before the ambulance; an officer is posted at each signal to hold the cross traffic; drivers are asked to keep the road clear and are offered a way round.</span></label>
        <div class="roadbox">${d.from ? `<b>From ${esc(d.fromName || '…')}</b>Picked on the map` : '<span class="muted2">Where does it set off?</span>'}</div>
        <div class="btnrow" style="margin-bottom:12px"><button class="btn btn-sm${d.from ? '' : ' btn-primary'}" id="a-pick">${d.from ? 'Pick again' : 'Pick on the map'}</button></div>
        <label>Hospital<input id="a-q" placeholder="Search a hospital" value="${esc(d.to ? d.to.name : d.q)}"></label>
        <div class="places" id="a-list">${!d.to && d.found ? d.found.slice(0, 6).map(p => `<button data-id="${esc(p.id)}"><b>${esc(p.name)}</b><span>${esc(p.more)}${p.km != null ? ` · ${p.km} km` : ''}</span></button>`).join('') || '<p class="muted2">No hospital found.</p>' : ''}</div>
        ${d.busy ? '<p class="muted2">Finding the route in live traffic…</p>' : d.rt ? `<div class="reach"><b>${G.mins(d.rt.duration)}</b> in live traffic${d.corridor && d.rt.duration - corridorTime(d.rt) >= 30 ? `, <b>about ${G.mins(corridorTime(d.rt))}</b> with the green corridor` : ''} · ${G.km(d.rt.total)}${d.rt.desc ? ` · via ${esc(d.rt.desc)}` : ''}<br>${d.sigs.length ? `${d.sigs.length} signal${d.sigs.length === 1 ? '' : 's'} on the way:` : 'No signal on this route in OpenStreetMap.'}</div>
          ${d.sigs.length ? `<ol class="amb-sigs">${d.sigs.map(x => `<li><span>${esc(x.name)}${x.src === 'inferred' && !x.status ? ' <small>(likely)</small>' : ''}</span><em>after ${G.mins(d.corridor ? x.atM / d.rt.total * corridorTime(d.rt) : x.eta)}</em></li>`).join('')}</ol>` : ''}` : ''}
        <button class="btn btn-primary" id="a-go"${d.rt ? '' : ' disabled'}>${d.corridor ? 'Dispatch with a green corridor' : 'Dispatch and clear the way'}</button>`;
      $('#a-cor').addEventListener('change', e => { d.corridor = e.target.checked; render(); });
      $('#a-pick').addEventListener('click', () => startPick('amb'));
      const q = $('#a-q'); let t = 0;
      q.addEventListener('input', () => {
        d.q = q.value; d.to = null; d.rt = null; clearTimeout(t);
        t = setTimeout(async () => { try { d.found = await G.nearby('hospital', d.from || A.c, d.q.trim()); } catch (e) { d.found = []; } render(); const n = $('#a-q'); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }, 350);
      });
      el.querySelectorAll('#a-list button').forEach(b => b.addEventListener('click', async () => {
        const pl = (d.found || []).find(x => x.id === b.dataset.id); d.to = { lat: pl.lat, lng: pl.lng, name: pl.name }; d.found = null; ambPlan();
      }));
      $('#a-go').addEventListener('click', dispatchAmb);
    } else {
      const d = planDraft, list = plans.filter(p => p.end >= Date.now() - DAY).sort((a, b) => a.start - b.start);
      el.innerHTML = `<h3>Plan for a known event</h3>
        <p class="hint">Citizens and police of the area are told ahead: a protest or rally 10 days before and again 1 day before; a VIP movement or a big event 1 day before (at 08:00 that day, or at once if that is past). Every ride in between starts with a reminder, and on the day the road closes in the apps by itself.</p>
        <div class="seg" id="p-type" style="margin-bottom:10px">${Object.entries(TYPE).map(([k, t]) => `<button data-v="${k}" class="${d.type === k ? 'on' : ''}">${t}</button>`).join('')}</div>
        <label>Name (optional)<input id="p-name" maxlength="60" placeholder="${d.type === 'protest' ? 'e.g. Farmers\' rally' : d.type === 'vip' ? 'e.g. Prime Minister\'s visit, G20 delegates' : 'e.g. Concert at the stadium'}" value="${esc(d.name)}"></label>
        <div class="roadbox">${d.path.length ? `<b>${esc(d.road || '…')}</b>${d.type === 'vip' ? 'Convoy route' : d.type === 'event' ? 'Road next to the venue' : 'Stretch closed'} picked on the map` : `<span class="muted2">${d.type === 'vip' ? 'Pick the convoy route on the map.' : d.type === 'event' ? 'Pick the road next to the venue.' : 'Pick the stretch that will be closed.'}</span>`}</div>
        <div class="btnrow" style="margin-bottom:12px"><button class="btn btn-sm${d.path.length ? '' : ' btn-primary'}" id="p-pick">${d.path.length ? 'Pick again' : 'Pick on the map'}</button></div>
        ${d.type === 'vip' ? `<label style="flex-direction:row;align-items:center;gap:8px;color:var(--ink-2)"><input type="checkbox" id="p-lane"${d.lane ? ' checked' : ''}> Reserve one lane only (the road stays open)</label>` : ''}
        <div class="row3"><label>Date<input type="date" id="p-day" min="${ymd(Date.now())}" value="${d.day}"></label><label>From<input type="time" id="p-from" value="${d.from}"></label><label>To<input type="time" id="p-to" value="${d.to}"></label></div>
        <button class="btn btn-primary" id="p-go"${d.path.length ? '' : ' disabled'}>Schedule and notify</button>
        <h3>Scheduled</h3><ul class="feed">${list.length ? list.map(p => {
          const st = p.stages.map(s => {
            const head = `<span class="badge">Notice</span> ${daysText(s.days)}`;
            if (s.sent) { const r = [...(nrec.get(s.noticeId) || new Map()).values()]; return `<div class="stage">${head}: sent ${fmtAt(s.sent)} · <b>${r.filter(x => x.role === 'citizen').length}</b> citizens, <b>${r.filter(x => x.role === 'police').length}</b> officers got it · <b>${r.filter(x => x.seen).length}</b> opened</div>`; }
            if (s.skipped) return `<div class="stage muted2">${head}: not sent (scheduled later than that; a later notice went out at once)</div>`;
            return `<div class="stage">${head}: due ${fmtAt(s.due)}${p.cancelled ? '' : ` <button class="btn btn-sm btn-ghost" data-now="${esc(p.id)}|${s.days}">Send now</button>`}</div>`;
          }).join('');
          return `<li class="${p.cancelled ? 'done' : ''}"><div class="h"><span>${TYPE[p.type]}${p.name ? ` · ${esc(p.name)}` : ''}</span><span>${fmtDay(p.start)}</span></div>
            <b>${esc(p.road)} · ${clock(p.start)}–${clock(p.end)}</b>${p.cancelled ? '<p>Called off.</p>' : ''}${st}
            ${p.cancelled ? '' : `<div class="acts"><button class="btn btn-sm btn-ghost" data-show="${esc(p.id)}">Show</button><button class="btn btn-sm btn-ghost" data-cancel="${esc(p.id)}">Call off</button></div>`}</li>`;
        }).join('') : '<li class="empty">No planned event yet.</li>'}</ul>`;
      el.querySelectorAll('#p-type button').forEach(b => b.addEventListener('click', () => { d.type = b.dataset.v; d.day = ymd(Date.now() + (d.type === 'protest' ? 10 : 1) * DAY); render(); }));
      $('#p-name').addEventListener('input', e => { d.name = e.target.value; });
      $('#p-pick').addEventListener('click', () => startPick('plan'));
      const ln = $('#p-lane'); if (ln) ln.addEventListener('change', e => { d.lane = e.target.checked; });
      $('#p-day').addEventListener('change', e => { d.day = e.target.value; });
      $('#p-from').addEventListener('change', e => { d.from = e.target.value; });
      $('#p-to').addEventListener('change', e => { d.to = e.target.value; });
      $('#p-go').addEventListener('click', schedule);
    }
  }
  // buttons inside cards that redraw often: act on pointerdown so a click is never lost
  document.addEventListener('pointerdown', e => {
    const n = e.target.closest('button[data-now]'), c = e.target.closest('button[data-cancel]'), s = e.target.closest('button[data-show]');
    if (n) { const [id, days] = n.dataset.now.split('|'), p = plans.find(x => x.id === id), st = p && p.stages.find(x => x.days === +days); if (st && !st.sent) { e.preventDefault(); sendNotice(p, st, true); } }
    if (c) { const p = plans.find(x => x.id === c.dataset.cancel); if (p && confirm(`Call off the ${TYPE[p.type].toLowerCase()} on ${p.road}? Everyone told is told it is called off.`)) cancelPlan(p); }
    if (s) { const p = plans.find(x => x.id === s.dataset.show); if (p && map) { const b = new gm.LatLngBounds(); p.path.forEach(q => b.extend(q)); map.fitBounds(b, 80); planDraft.path = p.path; pick.target = 'plan'; drawDraft(); } }
  });

  // ------------------------------------------------------------------ catch up, presence
  for (const m of HUB.history('report')) reportIn(m, false);
  for (const m of HUB.history('task')) if (m.area === me.area) tasks.set(m.taskId, { msg: m, status: 'sent' });
  for (const m of HUB.history('task-status')) { const t = tasks.get(m.taskId); if (t) { t.status = m.status; if (m.note) t.note = m.note; } }
  for (const r of reports.values()) { const t = [...tasks.values()].find(x => x.msg.reportId === r.msg.reportId); if (t) { r.task = t.msg.taskId; r.status = t.status === 'cleared' ? 'cleared' : 'officer'; } }
  for (const m of HUB.history('report-update')) { const r = reports.get(m.reportId); if (r && /looked at it/.test(m.text)) r.dismissed = true; }
  for (const m of HUB.history('signal-request')) if (m.area === me.area) sigReqs.set(m.reqId, { msg: m, reply: null });
  for (const m of HUB.history('signal-reply')) for (const r of sigReqs.values()) if (r.msg.reqId === m.reqId) r.reply = m;
  for (const m of HUB.history('advisory')) if (m.area === me.area) advs.set(m.advId, { msg: m, rec: new Map(), cleared: false });
  for (const m of HUB.history('advisory-clear')) { const a = advs.get(m.advId); if (a) a.cleared = true; }
  for (const m of HUB.history('receipt')) { const a = advs.get(m.advId); if (a) { const prev = a.rec.get(m.from) || {}; a.rec.set(m.from, { name: m.name, role: m.role, where: m.where || prev.where, seen: prev.seen || !!m.seen, choice: m.choice || prev.choice }); } }
  for (const m of HUB.history('notice-receipt')) { const p = plans.find(x => x.stages.some(s => s.noticeId === m.noticeId)); if (p) { const r = nrec.get(m.noticeId) || new Map(); const prev = r.get(m.from) || {}; r.set(m.from, { role: m.role, seen: prev.seen || !!m.seen }); nrec.set(m.noticeId, r); } }
  HUB.on('reset', () => { marks.cor.forEach(c => { c.line.setMap(null); c.edge.setMap(null); c.sigs.forEach(x => x.setMap(null)); }); marks.cor.clear(); reports.clear(); tasks.clear(); advs.clear(); sigReqs.clear(); ambs.length = 0; plans = []; savePlans(); logs.length = 0; drawAll(); stats(); render(); });
  setInterval(() => HUB.send('presence', { area: me.area }), 4000);
  HUB.send('presence', { area: me.area });
  window.addEventListener('beforeunload', () => HUB.send('bye', {}));
  checkNotices(); stats(); render();
  window.SAARTHI_CONTROL_API = { get map() { return map; }, area: me.area, addPlan, log, whenText, fmtDay, clock, ymd,
    go: t => { tab = t; tabs(); render(); simLayer(); }, rerender: () => { if (tab === 'sim') render(); },
    rerenderLive: () => { if (tab === 'live') render(); } };
  // ------------------------------------------------------------------ for the assistant (voice or typed commands)
  // It fills the same forms and presses the same buttons as the controller; nothing is sent without a "yes".
  const dismissReport = r => { r.dismissed = true; HUB.send('report-update', { reportId: r.msg.reportId, to: r.msg.from, text: 'The control room has looked at it. Thank you.' }); drawReports(); stats(); render(); };
  const showAt = (p, z) => { if (map && p) { map.panTo(p); map.setZoom(z || 17); } };
  async function closeStretch(a, b, o) { // the road between two points, as two clicks on the map; the draft is shown in Close a road
    Object.assign(draft, { fromReport: null, edited: false }, o && o.reason ? { reason: o.reason } : {}, o && o.mins != null ? { mins: o.mins } : {});
    tab = 'close'; tabs();
    pick.on = false; pick.target = 'close'; showPick(null); draft.path = [];
    if (!b || G.dist(a, b) < 25) { draft.path = [a]; draft.len = 0; await nameDraft(draft, null); } else await roadBetween(draft, a, b);
    redraft(); render(); drawDraft();
    if (map && draft.path.length > 1) { const bb = new gm.LatLngBounds(); draft.path.forEach(q => bb.extend(q)); map.fitBounds(bb, 80); } else showAt(draft.path[0], 17);
    return draft;
  }
  function setDraft(o) { // a title or message given is kept as given; otherwise both are written again from road, reason and time
    Object.assign(draft, o, { edited: o.title != null || o.body != null }); redraft(); render(); }
  async function ambulanceTo(from, q) { // where it sets off, and the hospital (the nearest, or the one named)
    Object.assign(ambDraft, { from, fromName: '…', to: null, q: q || '', found: null, rt: null, sigs: [] });
    tab = 'amb'; tabs(); render();
    G.road(from).then(r => { ambDraft.fromName = G.roadName(r); render(); });
    let list = [];
    try { list = await G.nearby('hospital', from, q || ''); } catch (e) { list = []; }
    if (!list.length) { ambDraft.found = []; render(); return null; }
    const h = list[0]; ambDraft.to = { lat: h.lat, lng: h.lng, name: h.name };
    await ambPlan();
    return ambDraft;
  }
  window.SAARTHI_LIVE = {
    role: 'controller', get map() { return map; }, area: me.area,
    state: () => ({
      reports: [...reports.values()].filter(r => !r.dismissed && r.status !== 'cleared').sort((a, b) => b.msg.at - a.msg.at),
      sigReqs: [...sigReqs.values()].filter(r => !r.reply).sort((a, b) => b.msg.at - a.msg.at),
      advs: [...advs.values()].filter(a => !a.cleared).sort((a, b) => b.msg.at - a.msg.at),
      pastAdvs: [...advs.values()].filter(a => a.cleared).sort((a, b) => b.msg.at - a.msg.at),
      ambs: ambs.filter(a => !a.done), plans: plans.filter(p => !p.cancelled && p.end >= Date.now()),
      bad: SG.list(me.area).filter(x => x.status === 'broken' || x.status === 'flashing'),
      citizens: citizens(), officers: officers(), tasks: [...tasks.values()], logs: logs.slice(0, 10), draft, ambDraft, tab,
    }),
    KIND, REASONS, clock,
    closeStretch, setDraft, send: sendAdvisory, clearDraft: () => { Object.assign(draft, { path: [], road: null, fromReport: null, edited: false, title: '', body: '' }); drawDraft(); render(); },
    sendOfficer, sendOfficerTo, draftFromReport, dismiss: dismissReport, answerSig, extend: extendAdv,
    reopen: a => { reopen(a); log(`${a.msg.where} reopened`); },
    ambulanceTo, dispatchAmb, ambLight, showAt, go: t => { tab = t; tabs(); render(); simLayer(); },
    mapType: t => { if (map) map.setMapTypeId(t); },
  };
  window.SAARTHI_CONTROL = { pick: startPick, click: onMapClick, picking: () => pick.on, plans: () => plans, amb: ambDraft, ambs, ambPlan }; // for testing
})();
