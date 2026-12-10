/* SAARTHI Live: Plan ahead, the one part that is a simulation.
 *
 * Google Maps and OpenStreetMap say nothing about what a closure will do to traffic, or how many vehicles there are.
 * For an event the city knows is coming (a protest, a VIP movement, a big event), SAARTHI's what-if planner simulates
 * the area's OpenStreetMap roads with typical traffic for that time of day: today's approach next to each candidate
 * plan, on identical traffic, and recommends one. The result is drawn on the live Google map, and "Schedule" turns it
 * into a planned event: the public notices (10 days / 1 day before) and the steps for police.
 *
 * Ready-made results (plan-ahead/<area>.json, the same planner run earlier with the default times) show at once;
 * any other choice is simulated here (about half a minute). */
(function () {
  'use strict';
  const W = window.SAARTHI_PLANNER, C = window.SAARTHI_CONTROL_API, SH = window.SAARTHI_SHELL;
  if (!W || !C) return;
  const esc = SH.esc, $ = s => document.querySelector(s), area = C.area, A = W.AREAS[area];
  if (!A) return;
  const hhmm = W.hhmm, DAY = 864e5;
  const TYPE = { protest: 'Protest / rally', vip: 'VIP movement', event: 'Big event' };
  const STARTS = []; for (let h = 7; h <= 21; h += 0.5) STARTS.push(h);

  const st = { type: 'protest', values: {}, day: C.ymd(Date.now() + 10 * DAY), res: null, running: false, prog: 0, status: '', note: '', scheduled: null };
  const vals = () => Object.assign(W.defaultsFor(st.type, area), st.values[st.type] || {});
  const setVal = (k, v) => { st.values[st.type] = Object.assign(st.values[st.type] || {}, { [k]: v }); st.res = null; st.scheduled = null; };

  // ------------------------------------------------------------------ the simulated roads, on the Google map
  const g = W.geoFor(area), net = g.net, [lat0, lon0] = net.center, kx = Math.cos(lat0 * Math.PI / 180) * 111320, ky = 110540;
  const ll = p => ({ lat: lat0 - (p[1] - net.size.h / 2) / ky, lng: lon0 + (p[0] - net.size.w / 2) / kx }); // network metres -> lat/lng
  const linkPath = id => (g.links[id] ? g.links[id].pts.map(ll) : []);
  function chain(ids) { // the links as one line along the road: the longest run where each link starts where the last ended
    const L = ids.map(id => g.links[id]).filter(Boolean), byFrom = new Map();
    for (const l of L) byFrom.set(l.from, l);
    const tos = new Set(L.map(l => l.to));
    let best = [];
    for (const s of L.filter(l => !tos.has(l.from)).concat(L)) {
      const run = [], seen = new Set(); let c = s;
      while (c && !seen.has(c.id)) { run.push(c); seen.add(c.id); c = byFrom.get(c.to); }
      if (run.reduce((a, l) => a + (l.length || 0), 0) > best.reduce((a, l) => a + (l.length || 0), 0)) best = run;
    }
    const out = [];
    for (const l of best) for (const p of l.pts) { const q = ll(p); const z = out[out.length - 1]; if (!z || Math.abs(z.lat - q.lat) + Math.abs(z.lng - q.lng) > 1e-6) out.push(q); }
    return out;
  }
  let shapes = [], visible = false;
  function clearMap() { shapes.forEach(x => x.setMap(null)); shapes = []; }
  function draw() {
    clearMap();
    const map = C.map; if (!map || !visible) return;
    const gm = window.google.maps, res = st.res, P = res ? res.P : W.build(Object.assign({ type: st.type }, vals()));
    const line = (path, o) => { if (path.length > 1) shapes.push(new gm.Polyline(Object.assign({ map, path, clickable: false }, o))); };
    const b = new gm.LatLngBounds(); let any = false;
    const fit = path => { path.forEach(p => { b.extend(p); any = true; }); };
    if (res) for (const r of (res.reco.routes || []).filter(r => r.ids).slice(0, 3)) { // the public diversions
      const path = chain(r.ids); fit(path);
      line(path, { strokeOpacity: 0, zIndex: 22, icons: [{ icon: { path: 'M 0,-1 0,1', strokeOpacity: 1, strokeColor: '#16a34a', scale: 4 }, offset: '0', repeat: '14px' }] });
    }
    if (P.type === 'protest') for (const id of P.closed) { const p = linkPath(id); line(p, { strokeColor: '#dc2626', strokeOpacity: 0.9, strokeWeight: 9, zIndex: 23 }); fit(p); }
    else if (P.type === 'vip') { const ids = res && res.reco.rec.key === 'lane' ? P.vip.laneLinks : P.vip.links; for (const id of ids) { const p = linkPath(id); line(p, { strokeColor: '#7c3aed', strokeOpacity: 0.85, strokeWeight: 7, zIndex: 23 }); fit(p); } }
    else {
      for (const id of P.parkLinks || []) { const p = linkPath(id); line(p, { strokeColor: '#d97706', strokeOpacity: 0.9, strokeWeight: 7, zIndex: 23 }); fit(p); }
      if (P.venue) { const v = ll([P.venue.x, P.venue.y]); shapes.push(new gm.Marker({ map, position: v, icon: window.SAARTHI_GMAPS.icon(window.google, 'flag', '#dc2626'), clickable: false, zIndex: 40 })); b.extend(v); any = true; }
    }
    if (any) { const d = map.getDiv(), pad = Math.max(10, Math.min(90, d.clientWidth / 6, d.clientHeight / 6)); map.fitBounds(b, pad); }
  }

  // ------------------------------------------------------------------ run: a ready-made result, or simulate now
  let saved = null;
  const loadSaved = () => saved || (saved = fetch(`plan-ahead/${area}.json`, { cache: 'no-cache' }).then(r => (r.ok ? r.json() : { results: {} })).then(j => j.results || {}).catch(() => ({})));
  loadSaved();
  function fromSaved(stored) {
    const res = JSON.parse(JSON.stringify(stored)), { P, reco } = res;
    reco.rec = P.arms.find(a => a.key === reco.rec.key) || reco.rec;
    delete P.dist; delete P.incident;
    return res;
  }
  async function run(exact) {
    if (st.running) return;
    st.running = true; st.res = null; st.prog = 0; st.note = ''; st.scheduled = null; C.rerender();
    const input = Object.assign(W.defaultsFor(st.type, area), { type: st.type }, vals());
    const all = await loadSaved();
    let hit = all[W.cacheKey(input)];
    if (!hit && !exact) {
      const same = Object.values(all).filter(r => r.P.type === input.type);
      hit = same.find(r => r.P.input.segment === input.segment && r.P.input.vipRoute === input.vipRoute) || same[0] || null;
      if (hit) { // nearest ready-made plan: the form is set to it, with a link to simulate the exact choice
        const v = {}; for (const k of Object.keys(hit.P.input)) if (!['type', 'area', 'disturbance'].includes(k)) v[k] = hit.P.input[k];
        st.mine = st.values[st.type]; st.values[st.type] = v; st.note = 'nearest ready-made plan to your choice';
      }
    }
    if (hit) {
      const res = fromSaved(hit), n = res.P.arms.length;
      for (let i = 1; i <= 10; i++) { await new Promise(r => setTimeout(r, 90)); st.prog = i / 10; st.status = `Comparing ${n} simulations of identical traffic…`; C.rerender(); }
      st.status = `${n} simulations compared (ready-made: run earlier with the same simulator)`;
      st.res = res; st.running = false; draw(); C.rerender(); return;
    }
    const r = W.createRun(Object.assign({}, input, { disturbance: false }), { seed: 7 }), t0 = performance.now();
    const tick = () => {
      r.step(28);
      st.prog = r.progress; st.status = `${r.label || 'Simulating'} (about half a minute)…`;
      if (Math.random() < 0.2) C.rerender();
      if (!r.done) { setTimeout(tick, 0); return; }
      st.status = `${r.result.P.arms.length} simulations in ${((performance.now() - t0) / 1000).toFixed(0)} s`;
      st.res = r.result; st.running = false; draw(); C.rerender();
    };
    setTimeout(tick, 30);
  }

  // ------------------------------------------------------------------ schedule: a planned event with notices
  function schedule() {
    const res = st.res; if (!res) return;
    const { P, reco } = res, rec = reco.rec;
    const [y, mo, d] = st.day.split('-').map(Number), midnight = new Date(y, mo - 1, d).getTime();
    const startH = P.type === 'event' ? P.input.start : P.start;
    const n = W.publicNotice(P, reco, { when: '{when}' });
    const ids = n.ids && n.ids.length ? n.ids : P.type === 'vip' ? P.vip.links : P.closed || [];
    let path = ids.length ? chain(ids) : [];
    if (!path.length && P.venue) path = [ll([P.venue.x, P.venue.y])];
    const road = P.type === 'protest' ? P.site.name : P.type === 'vip' ? P.vip.route : (P.venue ? P.venue.name : A.venue.name);
    const p = C.addPlan({ type: P.type, name: rec.short || rec.name, road, path, start: midnight + startH * 3600e3, end: midnight + P.end * 3600e3,
      steps: reco.actions || [], custom: { label: n.label, title: n.title, body: n.body },
      closes: P.type === 'protest' || (P.type === 'vip' && !['lane', 'rolling'].includes(rec.key)), simulated: true });
    if (p) { st.scheduled = p.id; SH.notify({ app: 'SAARTHI', title: 'Plan scheduled', body: `${rec.name}: ${road}, ${C.fmtDay(p.start)}. The notices go out by themselves; see Planned events.`, kind: 'ok', ms: 7000, sound: false }); C.rerender(); }
  }

  // ------------------------------------------------------------------ the panel
  function sel(k, label, options, cur) {
    return `<label>${label}<select data-k="${k}">${options.map(([v, t]) => `<option value="${v}"${String(v) === String(cur) ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select></label>`;
  }
  function render(el) {
    const v = vals(), res = st.res;
    let fields = '';
    if (st.type === 'protest') fields += sel('segment', 'Road blocked (both directions)', A.protest.map(x => [x.key, x.name]), v.segment);
    else if (st.type === 'vip') fields += sel('vipRoute', 'VIP route', A.vip.map(x => [x.key, x.name]), v.vipRoute)
      + `<div class="row2">${sel('convoys', 'Convoys', [[1, '1 convoy'], [2, '2 convoys'], [3, '3 convoys']], v.convoys)}${sel('holiday', 'Schools & offices', [[0, 'Open as usual'], [0.15, 'Closed by order (−15%)'], [0.3, 'Closed by order (−30%)']], v.holiday)}</div>`;
    else fields += sel('crowd', `Vehicles leaving ${A.venue.name}`, [500, 800, 1200, 2000].map(n => [n, `${n.toLocaleString('en-IN')} vehicles`]), v.crowd);
    fields += `<div class="row3"><label>Date<input type="date" id="s-day" min="${C.ymd(Date.now())}" value="${st.day}"></label>${sel('start', st.type === 'event' ? 'Event starts' : 'Starts', STARTS.map(h => [h, hhmm(h)]), v.start)}${sel('duration', 'Lasts', [[1, '1 hour'], [1.5, '1.5 hours'], [2, '2 hours']], v.duration)}</div>`;
    const rec = res && res.reco.rec, noWay = res && (res.reco.routes || []).some(r => r.noWay), ways = res ? (res.reco.routes || []).filter(r => r.ids).length : 0;
    el.innerHTML = `<h3>Plan ahead <span class="simtag">simulation</span></h3>
      <p class="hint">For an event you know is coming. Google Maps can't say what a closure will do to traffic, so SAARTHI simulates ${esc(A.label.split(' · ')[0])}'s roads (from OpenStreetMap) with typical traffic for that time: today's approach next to each possible plan, on identical traffic. It recommends one; Schedule sends the notices.</p>
      <div class="seg" id="s-type" style="margin-bottom:10px">${Object.entries(TYPE).map(([k, t]) => `<button data-v="${k}" class="${st.type === k ? 'on' : ''}">${t}</button>`).join('')}</div>
      <div id="s-fields">${fields}</div>
      <button class="btn btn-primary" id="s-run"${st.running ? ' disabled' : ''}>${st.running ? 'Simulating…' : 'Simulate and recommend'}</button>
      ${st.running || (res && st.status) ? `<div class="simprog"><i style="width:${(st.prog * 100).toFixed(0)}%"></i></div><p class="muted2">${esc(st.status)}${st.note ? ` · ${esc(st.note)} (<a href="#" id="s-exact">simulate my exact choice</a>, about half a minute)` : ''}</p>` : ''}
      ${res ? `<div class="simreco"><div class="k">Recommended plan · simulated</div><b>${esc(rec.name)}</b><p>${esc(rec.desc)}</p>
        <p class="muted2">On the map: ${res.P.type === 'protest' ? 'red, the closed road' : res.P.type === 'vip' ? `purple, the ${rec.key === 'lane' ? 'reserved lane' : 'VIP route'}` : 'amber, kerb lanes lost to parking; red flag, the venue'}${ways ? '; green dashes, the main diversions' : ''}.${noWay ? ' Some trips have no way through the area while it is closed: they are signed to go round it.' : ''}</p>
        ${st.scheduled ? '<button class="btn btn-sm" id="s-see">Scheduled ✓ · see Planned events</button>' : `<button class="btn btn-primary btn-sm" id="s-go">Schedule this plan on ${esc(C.fmtDay(new Date(st.day + 'T00:00').getTime()))}</button>`}
        <p class="fine">Citizens and police of the area are told ${res.P.type === 'protest' ? '10 days before, and again 1 day before' : '1 day before'} (at once if that is past). On the day, a closing plan closes the road in the apps by itself.</p></div>` : ''}`;
    el.querySelectorAll('#s-type button').forEach(b => b.addEventListener('click', () => { st.type = b.dataset.v; st.res = null; st.scheduled = null; st.status = ''; st.day = C.ymd(Date.now() + (st.type === 'protest' ? 10 : 1) * DAY); render(el); draw(); }));
    el.querySelectorAll('#s-fields select[data-k]').forEach(s => s.addEventListener('change', () => { const x = s.value; setVal(s.dataset.k, isNaN(+x) ? x : +x); st.status = ''; render(el); draw(); }));
    $('#s-day').addEventListener('change', e => { st.day = e.target.value || st.day; st.scheduled = null; render(el); });
    $('#s-run').addEventListener('click', () => run(false));
    const ex = $('#s-exact'); if (ex) ex.addEventListener('click', e => { e.preventDefault(); st.values[st.type] = st.mine; run(true); });
    const go = $('#s-go'); if (go) go.addEventListener('click', schedule);
    const see = $('#s-see'); if (see) see.addEventListener('click', () => C.go('plan'));
  }
  function show(on) { visible = on; if (on) draw(); else clearMap(); }
  window.SAARTHI_PLANAHEAD = { render, show, chain, ll, state: st, run };
})();
