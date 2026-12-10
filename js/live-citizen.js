/* SAARTHI Live: the citizen's app.
 *
 * Search a real place (Google Places), get the route in today's live traffic (Google Routes) and drive it: with the
 * phone's real GPS, or with "demo drive", where the car moves along the real route at the live traffic speed on each
 * stretch (so the trip takes Google's time in traffic). While driving:
 *  - an advisory from the control room on the route is told at the start of the ride (or as soon as it is sent), with
 *    a way round that avoids it (Google's alternatives in live traffic); the citizen chooses, the car waits;
 *  - a faster way that opens up on the way is offered (the route is checked against live traffic every minute);
 *  - slow traffic or a jam up to 1 km ahead (Google's traffic on the route) gives speed advice: how far to ease off;
 *  - every ride starts with a reminder of planned closures (protest, VIP movement, big event) in the area.
 * The control room sees where the citizen is, that an advisory was delivered, opened, and what was chosen. */
(function () {
  'use strict';
  const HUB = window.SAARTHI_HUB, SH = window.SAARTHI_SHELL, G = window.SAARTHI_GMAPS;
  const me = HUB.session(), A = G.AREAS[me.area] || G.AREAS.fco;
  const $ = s => document.querySelector(s), esc = SH.esc;
  const KINDS = [['crash', '💥', 'Crash'], ['breakdown', '🚗', 'Breakdown'], ['parking', '🅿️', 'Illegal parking'], ['jam', '🚦', 'Heavy jam'], ['signal', '🔴', 'Signal not working'], ['waterlogging', '🌊', 'Waterlogging'], ['pothole', '🕳️', 'Pothole'], ['other', '❓', 'Other']];
  const round5 = v => Math.max(5, Math.round(v / 5) * 5);

  $('#c-av').textContent = me.name[0];
  $('#c-hi').textContent = `Hi ${me.name.split(' ')[0]}`;

  // ------------------------------------------------------------------ state
  const src = { mode: 'demo', gps: null, gpsNote: 'Looking for your GPS position…' }; // mode: 'gps' | 'demo'
  let start = { lat: A.c.lat, lng: A.c.lng, name: '', set: false };  // the demo start: typed in "From" or tapped on the map (no route until then)
  const trip = { dest: null, options: [], rt: null, on: false, d: 0, v: 0, mul: 1, wait: false, suggest: null, taken: null, done: false, id: null, checkAt: 0 };
  const advs = new Map();      // advId -> { msg, path, cleared, told, onRoute, near, choice }
  const notices = new Map();   // planId -> latest plan notice
  const myReports = new Map(); // reportId -> { msg, updates }
  const found = { q: '', list: null, err: null }; // the place search results (kept across redraws)
  const fromFound = { q: '', list: null, err: null }; // the same, for where a demo drive starts
  let tab = 'trip', unread = 0, report = { kind: 'crash' }, here = null; // here: the road where I am (reverse geocoded)

  // ------------------------------------------------------------------ the map
  let map = null, gm = null;
  const shapes = { route: null, alt: null, car: null, dest: null, start: null, closures: new Map() };
  let follow = true;
  G.map($('#c-map'), A.c, 15, { noZoom: true }).then(m => {
    map = m; gm = window.google.maps;
    map.addListener('dragstart', () => { follow = false; });
    map.addListener('click', e => { // demo: tap the map to choose where the trip starts
      if (trip.on || src.mode !== 'demo') return;
      start = { lat: e.latLng.lat(), lng: e.latLng.lng(), name: 'the point you tapped', set: true };
      fromFound.q = ''; fromFound.list = null;
      G.road(start).then(r => { start.name = G.roadName(r); fromFound.q = start.name; render(); });
      replan(); draw(); render();
    });
    draw();
  }).catch(() => {});
  $('#z-in').addEventListener('click', () => map && map.setZoom(map.getZoom() + 1));
  $('#z-out').addEventListener('click', () => map && map.setZoom(map.getZoom() - 1));
  $('#z-me').addEventListener('click', () => { follow = true; if (map) map.panTo(pos()); });

  // where the car is now
  function pos() {
    if (trip.on && trip.rt && src.mode === 'demo') return G.at(trip.rt, trip.d);
    if (src.mode === 'gps' && src.gps) return src.gps;
    return start;
  }
  const line = (path, o) => new gm.Polyline(Object.assign({ path, map, clickable: false }, o));
  // Demo drive, shown smoothly: the car moves every frame at its speed between the 1-second steps, and the route line
  // keeps only the part still ahead of it.
  let stepAt = performance.now(), carHead = null, carKind = null;
  function shownD() {
    if (!trip.on || !trip.rt || src.mode !== 'demo' || trip.wait) return trip.d;
    const d = trip.d + (trip.v || 0) * trip.mul * Math.min(1.2, (performance.now() - stepAt) / 1000);
    return Math.min(d, trip.stop == null ? trip.rt.total : Math.max(trip.d, trip.stop));
  }
  const shownPos = () => (trip.on && trip.rt && src.mode === 'demo' ? G.at(trip.rt, shownD()) : pos());
  function placeCar(p) {
    shapes.car.setPosition(p);
    const kind = trip.on ? 'car' : 'dot', h = Math.round(p.heading || 0);
    if (kind !== carKind || carHead == null || Math.abs(h - carHead) > 3) { carKind = kind; carHead = h; shapes.car.setIcon(G.icon(window.google, kind, '#2a78d6', h)); }
  }
  let routeAt = 0;
  let panAt = 0;
  (function frame() {
    requestAnimationFrame(frame);
    if (!map || !shapes.car || !trip.on || !trip.rt || src.mode !== 'demo') return;
    const d = shownD(), p = G.at(trip.rt, d), now = performance.now();
    placeCar(p);
    if (shapes.route && now - routeAt > 80) { routeAt = now; shapes.route.setPath(G.ahead(trip.rt, d)); }
    if (follow && now - panAt > 1000) { panAt = now; map.panTo(p); } // Google glides the map along behind the car
  })();
  function draw() {
    if (!map) return;
    const p = shownPos();
    if (!shapes.car) shapes.car = new gm.Marker({ map, zIndex: 50, clickable: false, optimized: false }); // drawn at once on every move
    placeCar(p);
    // route: on a trip, only what is left of it
    const path = trip.rt ? (trip.on && src.mode === 'demo' ? G.ahead(trip.rt, shownD()) : trip.on ? G.ahead(trip.rt, trip.d) : trip.rt.path) : null;
    if (path && !shapes.route) shapes.route = line(path, { strokeColor: '#2a78d6', strokeOpacity: 0.85, strokeWeight: 6, zIndex: 10 });
    if (shapes.route) { if (path) { shapes.route.setPath(path); shapes.route.setMap(map); } else shapes.route.setMap(null); }
    if (shapes.alt) shapes.alt.setMap(null);
    shapes.alt = trip.suggest ? line(trip.suggest.rt.path, { strokeOpacity: 0, zIndex: 11,
      icons: [{ icon: { path: 'M 0,-1 0,1', strokeOpacity: 1, strokeColor: '#16a34a', strokeWeight: 5, scale: 3 }, offset: '0', repeat: '14px' }] }) : null;
    if (!shapes.dest) shapes.dest = new gm.Marker({ map, zIndex: 40, clickable: false });
    shapes.dest.setVisible(!!trip.dest);
    if (trip.dest) { shapes.dest.setPosition(trip.dest); shapes.dest.setIcon(G.icon(window.google, 'flag', '#0b6e50')); }
    // closures (advisories and planned closures on now)
    for (const [id, a] of advs) {
      let l = shapes.closures.get(id);
      if (a.cleared || !a.path || !a.path.length) { if (l) { l.setMap(null); shapes.closures.delete(id); } continue; }
      if (!l) { l = G.closedLine(gm, map, a.path, { info: a.msg.info, w: a.msg.info ? 6 : 8 }); shapes.closures.set(id, l); }
    }
    if (follow && trip.on && src.mode !== 'demo') map.panTo(p);
  }

  // ------------------------------------------------------------------ the position: GPS or demo
  G.gps(p => {
    const first = !src.gps;
    src.gps = p; src.gpsNote = `GPS ±${Math.round(p.acc)} m`;
    if (first) { // a real position: use it, unless it is far from the area (then the demo start stays)
      const far = G.dist(p, A.c) > 40000;
      if (!far && !trip.on) { src.mode = 'gps'; replan(); }
      src.gpsNote = far ? `Your GPS is ${Math.round(G.dist(p, A.c) / 1000)} km from ${A.short}: using demo drive` : src.gpsNote;
      if (map && !far) map.panTo(p);
    }
    if (src.mode === 'gps' && trip.on && trip.rt) {
      const al = G.along(trip.rt, p, trip.d);
      if (al.off < 60) trip.d = Math.max(trip.d, al.d);
      trip.v = p.speed != null && p.speed >= 0 ? p.speed : trip.v;
      if (al.off > 120 && Date.now() - trip.checkAt > 15000) { trip.checkAt = Date.now(); refresh(true); } // off the route: a new route from here
    }
    whereAmI(); draw(); tickUi();
  }, err => { if (src.gpsNote === err) return; src.gpsNote = err; if (src.mode === 'gps' && !src.gps) src.mode = 'demo'; render(); });

  let roadAt = 0;
  function whereAmI() { // the road name under the car, at most every 8 s
    if (Date.now() - roadAt < 8000) return;
    roadAt = Date.now();
    G.road(pos()).then(r => { here = r; if (tab === 'report') render(); else tickUi(); });
  }

  // ------------------------------------------------------------------ routes
  let planSeq = 0;
  async function replan() {
    if (!trip.dest || trip.on) return;
    if (src.mode === 'demo' && !start.set) { trip.rt = null; trip.options = []; draw(); render(); return; } // asks where it starts first
    const seq = ++planSeq;
    try {
      const rs = await G.routes(pos(), trip.dest, { alternatives: true });
      if (seq !== planSeq) return;
      trip.options = rs; trip.rt = rs[0] || null; trip.err = null; trip.done = false; trip.suggest = null; trip.taken = null;
      if (map && trip.rt) { const b = new gm.LatLngBounds(); for (const p of trip.rt.path) b.extend(p); map.fitBounds(b, 40); follow = false; }
    } catch (e) { trip.rt = null; trip.err = e.message; }
    draw(); render();
  }
  // Routes in live traffic that avoid every closed stretch, fastest first. Google does not know our closures, so when
  // all its alternatives use a closed stretch, ask again through detour points either side of it (as a driver would).
  const offset = (p, deg, m) => ({ lat: p.lat + m * Math.cos(deg * Math.PI / 180) / 111320,
    lng: p.lng + m * Math.sin(deg * Math.PI / 180) / (111320 * Math.cos(p.lat * Math.PI / 180)) });
  async function avoiding(from, to, closed) {
    const ok = r => !closed.some(c => G.hits(r, c.path) != null);
    const fast = list => list.filter(ok).sort((x, y) => x.duration - y.duration);
    const rs = await G.routes(from, to, { alternatives: true });
    let good = fast(rs);
    if (good.length || !rs.length) return good;
    const vias = [];
    for (const c of closed.filter(c => G.hits(rs[0], c.path) != null)) {
      const a = c.path[0], b = c.path[c.path.length - 1], mid = { lat: (a.lat + b.lat) / 2, lng: (a.lng + b.lng) / 2 };
      const h = G.heading(a, b);
      for (const d of [400, 900]) for (const side of [90, -90]) vias.push(offset(mid, h + side, d));
    }
    const more = await Promise.all(vias.slice(0, 8).map(v => G.routes(from, to, { via: [v] }).catch(() => [])));
    good = fast(more.flat());
    return good;
  }
  const sameWay = (a, b) => { // how much of route a runs along route b (0..1)
    let n = 0, k = 0; for (let i = 0; i < a.path.length; i += 4) { k++; if (G.near(a.path[i], b.path) < 30) n++; }
    return k ? n / k : 0;
  };
  const remaining = () => trip.rt ? { total: trip.rt.total - trip.d } : null;
  // every minute on the trip (and when off the route): the route again from here in live traffic
  async function refresh(offRoute) {
    if (!trip.on || !trip.dest || trip.wait) return;
    const here = pos(), left = { path: trip.rt.path.slice(G.at(trip.rt, trip.d).i) };
    try {
      const rs = await G.routes(here, trip.dest, { alternatives: true });
      if (!trip.on || !rs.length) return;
      const closed = activeClosures();
      const ok = r => !closed.some(a => G.hits(r, a.path) != null);
      const mine = rs.map(r => ({ r, s: sameWay(r, left) })).sort((x, y) => y.s - x.s)[0];
      const keep = offRoute || mine.s < 0.7 ? rs.find(ok) || rs[0] : mine.r;
      const best = rs.filter(ok).sort((x, y) => x.duration - y.duration)[0];
      trip.rt = keep; trip.d = 0;
      if (best && best !== keep && keep.duration - best.duration > 120 && !trip.suggest) {
        trip.suggest = { rt: best, why: 'faster', saves: keep.duration - best.duration };
        SH.notify({ app: 'SAARTHI', title: `Faster way: saves ${G.mins(trip.suggest.saves)}`, body: `Traffic has changed. ${best.desc ? `Via ${best.desc}, ` : ''}${G.mins(best.duration)} to arrive instead of ${G.mins(keep.duration)}.`,
          kind: 'info', ms: 12000, actions: [{ label: 'Take it', fn: takeSuggestion }, { label: 'No thanks', fn: noThanks }] });
      }
    } catch (e) { /* keep the route we have */ }
    draw(); render();
  }
  setInterval(() => { if (trip.on && !trip.wait && Date.now() - trip.checkAt > 60000) { trip.checkAt = Date.now(); refresh(false); } }, 5000);

  function takeSuggestion() {
    const s = trip.suggest; if (!s) return;
    trip.taken = { saves: s.saves, adv: s.adv };
    if (s.adv) { const a = advs.get(s.adv); if (a) { a.choice = 'reroute'; HUB.send('receipt', { advId: s.adv, choice: 'reroute', seen: true, where: a.where }); } }
    trip.rt = s.rt; trip.d = trip.on ? 0 : trip.d; trip.suggest = null; trip.wait = false;
    draw(); render();
  }
  function noThanks() {
    const s = trip.suggest; if (!s) return;
    if (s.adv) { const a = advs.get(s.adv); if (a) { a.choice = 'keep'; HUB.send('receipt', { advId: s.adv, choice: 'keep', seen: true, where: a.where }); } }
    trip.suggest = null; trip.wait = false; draw(); render();
  }

  // ------------------------------------------------------------------ the trip
  const logTrip = status => HUB.send('trip', { tripId: trip.id, status, fromName: src.mode === 'gps' ? 'My location (GPS)' : start.name, toName: trip.dest ? trip.dest.name : '', km: trip.rt ? +(trip.rt.total / 1000).toFixed(1) : 0 });
  function startTrip() {
    if (!trip.rt) return;
    SH.askPermission();
    trip.on = true; trip.d = 0; trip.done = false; trip.checkAt = Date.now(); trip.taken = null; trip.suggest = null; trip.wait = false;
    trip.id = `trip-${Date.now().toString(36)}`; follow = true; told = { key: null, at: 0 };
    logTrip('started');
    plannedNow(); rideReminder(); // first the reminder of what is planned, then any alert for this ride
    checkAll(true); draw(); render();
  }
  function endTrip(arrived) {
    logTrip(arrived ? 'arrived' : 'ended early');
    if (src.mode === 'demo') { const p = G.at(trip.rt, trip.d); start = { lat: p.lat, lng: p.lng, name: arrived && trip.dest ? trip.dest.name : 'where you stopped', set: true }; fromFound.q = start.name; }
    trip.on = false; trip.done = !!arrived; trip.wait = false; trip.suggest = null; trip.rt = null; trip.options = [];
    if (!arrived) replan();
    draw(); render();
  }
  // demo drive: the car moves at the live traffic speed of the stretch it is on
  let last = performance.now();
  setInterval(() => {
    const now = performance.now(), dt = Math.min(2, (now - last) / 1000); last = now;
    if (!trip.on || !trip.rt) return;
    if (src.mode === 'demo' && !trip.wait) {
      const s = G.stretchAt(trip.rt, trip.d), closedAt = closedAhead();
      let v = s.ms;
      if (closedAt != null && closedAt - trip.d < 40) v = 0; // a barricade: the car stops there
      else if (closedAt != null && closedAt - trip.d < 150) v = Math.min(v, 4); // and slows down before it
      trip.v = v; trip.d = Math.min(trip.rt.total, trip.d + v * dt * trip.mul);
      trip.stop = closedAt != null ? closedAt - 40 : null; stepAt = performance.now();
    }
    atBarricade();
    if (trip.d >= trip.rt.total - 15) { SH.notify({ app: 'SAARTHI', title: 'You have arrived', body: trip.dest ? trip.dest.name : '', kind: 'ok', ms: 5000, sound: false }); endTrip(true); return; }
    whereAmI(); draw(); tickUi();
  }, 1000);

  // At a closed road (within 40 m of it) with no way round taken: find a route from here that avoids every closure and
  // take it, as a driver turns round at a barricade. If none is found, try again every 30 s.
  let turning = { busy: false, at: 0, told: 0 };
  async function atBarricade() {
    const ca = closedAhead();
    if (ca == null || ca - trip.d > 40 || turning.busy || Date.now() - turning.at < 30000) return;
    turning.busy = true; turning.at = Date.now();
    const a = activeClosures().find(c => G.hits(trip.rt, c.path, trip.d) === ca);
    let alt = null;
    try { alt = (await avoiding(pos(), trip.dest, activeClosures()))[0] || null; } catch (e) { /* tried again in 30 s */ }
    turning.busy = false;
    if (!trip.on) return;
    const where = a ? (a.msg.where || a.msg.title) : 'the road';
    if (alt) {
      if (a) { a.choice = 'reroute'; HUB.send('receipt', { advId: a.msg.advId, choice: 'reroute', seen: true, where: 'on-route' }); }
      trip.rt = alt; trip.d = 0; trip.suggest = null; trip.wait = false; trip.taken = { adv: a && a.msg.advId };
      SH.notify({ app: 'SAARTHI', title: `${where} is closed: new route`, kind: 'warn', ms: 10000,
        body: `Turn round here. ${alt.desc ? `Via ${alt.desc}, ` : ''}${G.mins(alt.duration)} to arrive.` });
    } else if (Date.now() - turning.told > 120000) {
      turning.told = Date.now();
      SH.notify({ app: 'SAARTHI', title: `${where} is closed`, kind: 'crit', ms: 10000, body: 'No way round found yet. SAARTHI tries again every 30 seconds.' });
    }
    draw(); render();
  }

  // ------------------------------------------------------------------ speed advice (Google's traffic on the route)
  let told = { key: null, at: 0 };
  function speedAdvice() {
    if (!trip.on || !trip.rt) return null;
    const rt = trip.rt, d = trip.d;
    const s = rt.iv.find(x => x.speed !== 'NORMAL' && x.to > d && x.from - d <= 1000);
    if (!s) return null;
    const gap = Math.max(0, s.from - d), q = G.kmh(s.ms), what = s.speed === 'TRAFFIC_JAM' ? 'Jam' : 'Slow traffic';
    const now = Math.max(G.kmh(trip.v || G.stretchAt(rt, d).ms), q);
    if (gap < 30) return { key: s.from, kind: 'in', target: round5(q), text: `${what} here, moving about ${q} km/h. Keep a steady ${round5(q)} km/h: no need to keep braking and speeding up.` };
    if (now <= q + 5) return null;
    const target = Math.max(round5(q), Math.min(round5(now), round5(q + (now - q) * gap / 1000)));
    const sooner = Math.round(gap / (now / 3.6) > 0 ? gap / (target / 3.6) - gap / (now / 3.6) : 0);
    return { key: s.from, kind: 'ahead', target, text: `${what} ${G.km(gap)} ahead (moving about ${q} km/h): ease off to ${target} km/h now from ${now}. Rushing gets you to the queue only ${sooner} s sooner, to wait in it.` };
  }
  function speakSpeed(a) { // once for each slow stretch ahead, at most every 45 s
    if (!a || a.kind === 'in' || told.key === a.key || Date.now() - told.at < 45000) return;
    told = { key: a.key, at: Date.now() };
    SH.notify({ app: 'SAARTHI', title: `Ease off to ${a.target} km/h`, body: a.text, kind: 'info', ms: 9000 });
  }
  const speedLine = a => (a ? `<span class="tgt">${a.target}<small>km/h</small></span><span>${esc(a.text)}</span>` : '');

  // ------------------------------------------------------------------ advisories from the control room
  // For the people it concerns: a trip whose route goes through it (told at the start of the ride, or as soon as it is
  // sent), or anyone within 500 m of it. Nobody else sees it.
  const activeClosures = () => [...advs.values()].filter(a => !a.cleared && !a.msg.info && a.path && a.path.length && (!a.until || a.until > Date.now()));
  function closedAhead() {
    if (!trip.rt) return null;
    let m = null; for (const a of activeClosures()) { const h = G.hits(trip.rt, a.path, trip.d); if (h != null && (m == null || h < m)) m = h; }
    return m;
  }
  function advIn(m) {
    if (m.area && m.area !== me.area) return;
    if (!advs.has(m.advId)) {
      const a = { msg: m, path: m.path || [], cleared: false, told: false };
      const old = m.replaces && advs.get(m.replaces);
      if (old && old.told) { // the same closure kept longer: whoever was told about it stays told (and keeps their choice)
        Object.assign(a, { told: true, routeTold: old.routeTold, onRoute: old.onRoute, where: old.where, choice: old.choice, seenSent: old.seenSent });
        HUB.send('receipt', { advId: m.advId, where: old.where, seen: !!old.seenSent, choice: old.choice, carried: true });
      }
      advs.set(m.advId, a);
    }
    checkAll(false); draw(); render();
  }
  HUB.on('advisory', m => advIn(m));
  HUB.on('advisory-clear', m => {
    const a = advs.get(m.advId); if (!a) return;
    a.cleared = true; a.clearText = m.text || 'Open again.';
    if (a.told) SH.notify(m.replaced // the controller kept it closed longer: a new advisory with the later time replaces this one
      ? { app: 'SAARTHI · Traffic Control', title: `Still closed: ${a.msg.where || a.msg.title}`, body: a.clearText, kind: 'warn', ms: 8000, sound: false }
      : { app: 'SAARTHI · Traffic Control', title: `Open again: ${a.msg.where || a.msg.title}`, body: a.clearText, kind: 'ok', ms: 6000, sound: false });
    draw(); render();
  });
  for (const m of HUB.history('advisory')) advIn(m);
  for (const m of HUB.history('advisory-clear')) { const a = advs.get(m.advId); if (a) { a.cleared = true; a.clearText = m.text; } }

  async function evaluate(a) {
    const p = pos(), near = G.near(p, a.path) <= 500;
    const onRoute = trip.on && trip.rt && G.hits(trip.rt, a.path, trip.d) != null;
    // told once as "near you"; told again, with the way round, when a trip through it starts
    if (onRoute ? a.routeTold : (!near || a.told)) return;
    if (onRoute) { if (a.busy) return; a.routeTold = true; }
    const first = !a.told;
    a.told = true; a.onRoute = onRoute; a.where = onRoute ? 'on-route' : G.near(p, a.path) < 40 ? 'on-road' : 'near';
    HUB.send('receipt', { advId: a.msg.advId, where: a.where });
    if (first) { unread++; badge(); }
    if (a.msg.corridor && onRoute && trip.on) { // a green corridor for an ambulance on the route: nothing is closed, but offer a way round that keeps off it
      render();
      let alt = null;
      try { alt = (await avoiding(pos(), trip.dest, [a]))[0] || null; } catch (e) { /* none */ }
      if (!trip.on) return;
      const mine = trip.rt.duration * (1 - trip.d / trip.rt.total);
      if (alt && alt.duration - mine < 300) { // not more than 5 min longer
        trip.suggest = { rt: alt, adv: a.msg.advId, why: 'corridor', saves: mine - alt.duration };
        const t = alt.duration - mine;
        SH.notify({ app: 'SAARTHI · Traffic Control', title: `${a.msg.title}: way round`, kind: 'crit', ms: 15000, tag: `${a.msg.advId}:route`, sound: true,
          body: `${a.msg.body} It is on your route.\n➜ Way round: ${alt.desc ? `via ${alt.desc}, ` : ''}${G.mins(alt.duration)} to arrive${Math.abs(t) < 60 ? ', about the same time.' : t > 0 ? `, ${G.mins(t)} longer.` : `, ${G.mins(-t)} faster.`}`,
          actions: [{ label: 'Take the way round', fn: () => { seen(a); takeSuggestion(); } }, { label: 'Keep my route', fn: () => { seen(a); noThanks(); } }], onOpen: () => seen(a) });
      } else SH.notify({ app: 'SAARTHI · Traffic Control', title: a.msg.title, body: `${a.msg.body} It is on your route: keep left when the ambulance comes.`, kind: 'crit', ms: 12000, tag: `${a.msg.advId}:route`, sound: true, onOpen: () => seen(a) });
      render(); return;
    }
    if (a.msg.info) { // e.g. an ambulance coming along the road: nothing is closed, so no way round, just be told
      SH.notify({ app: 'SAARTHI · Traffic Control', title: a.msg.title, body: `${a.msg.body}${onRoute ? ' It uses your route.' : ` It is ${Math.round(G.near(p, a.path))} m from you.`}`, kind: onRoute ? 'crit' : 'warn', ms: 12000, tag: `${a.msg.advId}:${onRoute ? 'route' : 'near'}`, sound: onRoute, onOpen: () => seen(a) });
      render(); return;
    }
    if (!onRoute) {
      SH.notify({ app: 'SAARTHI · Traffic Control', title: a.msg.title, body: `${a.msg.body} It is ${Math.round(G.near(p, a.path))} m from you.`, kind: 'warn', ms: 12000, tag: a.msg.advId,
        onOpen: () => seen(a) });
      render(); return;
    }
    // on the route: find a way round in live traffic that avoids it, and let the citizen choose (the car drives on
    // meanwhile; it would stop only at the barricade, where it turns round by itself: see atBarricade)
    render();
    let alt = null;
    try {
      alt = (await avoiding(pos(), trip.dest, activeClosures()))[0] || null;
    } catch (e) { /* no way round known */ }
    if (!trip.on) return;
    const mine = trip.rt.duration * (1 - trip.d / trip.rt.total);
    if (alt) {
      trip.suggest = { rt: alt, adv: a.msg.advId, why: 'closure', saves: mine - alt.duration };
      const t = alt.duration - mine;
      const cost = Math.abs(t) < 60 ? 'About the same time as your usual way, and you avoid the closed road.' : t > 0 ? `It takes ${G.mins(t)} longer than your usual way would without the closure.` : `It saves ${G.mins(-t)}.`;
      SH.notify({ app: 'SAARTHI · Traffic Control', title: `${a.msg.title}: take the way round`, kind: 'crit', ms: 15000, tag: `${a.msg.advId}:route`, sound: true,
        body: `${a.msg.body} It is on your route.\n➜ Way round: ${alt.desc ? `via ${alt.desc}, ` : ''}${G.mins(alt.duration)} to arrive.\n⏱ ${cost}`,
        actions: [{ label: 'Take suggested route', fn: () => { seen(a); takeSuggestion(); } }, { label: 'Keep my route', fn: () => { seen(a); noThanks(); } }], onOpen: () => seen(a) });
    } else {
      SH.notify({ app: 'SAARTHI · Traffic Control', title: a.msg.title, body: `${a.msg.body} It is on your route. No way round found yet; SAARTHI keeps looking.`, kind: 'crit', ms: 15000, tag: `${a.msg.advId}:route`, onOpen: () => seen(a) });
    }
    draw(); render();
  }
  function seen(a) { if (a.seenSent) return; a.seenSent = true; HUB.send('receipt', { advId: a.msg.advId, seen: true, where: a.where }); }
  function checkAll() { for (const a of advs.values()) if (!a.cleared && a.path && a.path.length) evaluate(a); }
  setInterval(() => { plannedNow(); checkAll(); }, 5000);

  // ------------------------------------------------------------------ planned closures (notices from the control room)
  // A protest / rally is told 10 days and 1 day before, a VIP movement or big event 1 day before. Kept under
  // "Coming up" in Alerts until it is over; every ride starts with a reminder; on the day it works like an advisory.
  function noticeIn(m, live) {
    if (m.area && m.area !== me.area) return;
    const had = notices.get(m.planId);
    if (had && had.at > m.at) return;
    notices.set(m.planId, m);
    if (live) {
      HUB.send('notice-receipt', { noticeId: m.noticeId });
      SH.notify({ app: 'SAARTHI · Planned in your area', title: m.title, body: m.body, kind: m.stage === 'cancelled' ? 'ok' : 'warn', ms: 12000,
        onOpen: () => { HUB.send('notice-receipt', { noticeId: m.noticeId, seen: true }); tab = 'alerts'; tabs(); render(); } });
      unread++; badge();
    }
    plannedNow(); render();
  }
  for (const m of HUB.history('plan-notice')) noticeIn(m, false);
  HUB.on('plan-notice', m => noticeIn(m, true));
  function plannedNow() {
    const now = Date.now();
    for (const n of notices.values()) {
      const id = `plan:${n.planId}`, a = advs.get(id), on = n.closes && n.stage !== 'cancelled' && n.start <= now && now <= n.end;
      if (on && !a) advs.set(id, { msg: { advId: id, kind: 'closure', title: n.label, where: n.label, body: `Planned for today: ${n.label}.`, at: n.start, area: n.area }, path: n.path || [], cleared: false, told: false, planned: true });
      if (!on && a && !a.cleared) { a.cleared = true; a.clearText = n.stage === 'cancelled' ? 'Called off.' : 'The planned closure is over: open again.'; }
    }
  }
  function rideReminder() {
    const now = Date.now(), rt = trip.rt;
    const up = [...notices.values()].filter(n => n.stage !== 'cancelled' && n.end >= now && !(n.closes && n.start <= now)).sort((x, y) => x.start - y.start);
    if (!up.length) return;
    const day = ms => { const d = Math.round((new Date(ms).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 864e5); return d <= 0 ? 'today' : d === 1 ? 'tomorrow' : `${new Date(ms).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })} (in ${d} days)`; };
    const hm = ms => new Date(ms).toTimeString().slice(0, 5);
    const lines = up.slice(0, 3).map(n => `${n.label}: ${day(n.start)}, ${hm(n.start)}–${hm(n.end)}.${rt && G.hits(rt, n.path || []) != null ? ' This route uses it: plan another way for that day.' : ''}`);
    told.at = Date.now() - 45000 + 12000; // the speed advice waits 12 s, so this card can be read first
    SH.notify({ app: 'SAARTHI · Planned in your area', title: up.length > 1 ? `Coming up: ${up.length} planned closures` : 'Coming up: planned closure', body: lines.join('\n'), kind: 'info', ms: 10000,
      onOpen: () => { for (const n of up) HUB.send('notice-receipt', { noticeId: n.noticeId, seen: true }); tab = 'alerts'; tabs(); render(); } });
  }

  // ------------------------------------------------------------------ my reports
  HUB.on('report-update', m => {
    const r = myReports.get(m.reportId); if (!r) return;
    r.updates.push(m);
    SH.notify({ app: 'SAARTHI · Traffic Control', title: 'Update on your report', body: m.text, kind: 'ok', ms: 8000 });
    render();
  });

  // ------------------------------------------------------------------ presence: the control room sees me
  let presAt = 0;
  setInterval(() => {
    if (!trip.on && Date.now() - presAt < 4000) return; presAt = Date.now(); // every second on a trip, else every 4 s
    const p = pos();
    HUB.send('presence', { lat: +p.lat.toFixed(6), lng: +p.lng.toFixed(6), onTrip: trip.on, gps: src.mode === 'gps', speed: trip.on ? G.kmh(trip.v) : 0,
      to: trip.on && trip.dest ? trip.dest.name : null, eta: trip.on && trip.rt ? Math.round((trip.rt.total - trip.d) / Math.max(1, trip.rt.total) * trip.rt.duration) : null,
      route: trip.on && trip.rt ? G.thin(G.ahead(trip.rt, trip.d), 40) : null });
  }, 1000);
  HUB.on('presence', m => { if (m.role === 'controller' && m.area === me.area) $('#c-ctl').textContent = `Control room online · ${m.name}`; });

  // ------------------------------------------------------------------ the sheet
  function badge() { const n = $('#c-bn'), t = $('#c-tn'); n.hidden = t.hidden = !unread; n.textContent = t.textContent = unread; }
  function tabs() { document.querySelectorAll('#c-tabs button').forEach(b => b.classList.toggle('on', b.dataset.t === tab)); }
  document.querySelectorAll('#c-tabs button').forEach(b => b.addEventListener('click', () => { tab = b.dataset.t; tabs(); render(); }));
  $('#c-bell').addEventListener('click', () => { tab = 'alerts'; tabs(); render(); });

  // the place search: results are kept, so a redraw of the sheet does not lose them
  let searchSeq = 0, searchT = 0;
  function foundHTML(F = found) {
    if (F.err) return `<p class="muted2">${esc(F.err)}</p>`;
    if (!F.list) return '';
    return F.list.length ? F.list.slice(0, 6).map(p => `<button data-id="${esc(p.id)}"><b>${esc(p.name)}</b><span>${esc(p.more)}${p.km != null ? ` · ${p.km} km` : ''}</span></button>`).join('') : '<p class="muted2">No place found.</p>';
  }
  function bindFrom() { // where a demo drive starts
    const box = $('#f-list'); if (!box) return;
    box.innerHTML = foundHTML(fromFound);
    box.querySelectorAll('button').forEach(b => b.addEventListener('click', async () => {
      const pl = await G.place(b.dataset.id);
      start = { lat: pl.lat, lng: pl.lng, name: pl.name, set: true };
      fromFound.list = null; fromFound.q = pl.name;
      if (map) map.panTo(start);
      replan(); draw(); render();
    }));
  }
  function bindFound() {
    const box = $('#t-list'); if (!box) return;
    box.innerHTML = foundHTML();
    box.querySelectorAll('button').forEach(b => b.addEventListener('click', async () => {
      const pl = await G.place(b.dataset.id);
      trip.dest = { lat: pl.lat, lng: pl.lng, name: pl.name, address: pl.address };
      found.list = null; found.q = pl.name;
      replan(); render();
    }));
  }
  function search(q, F = found, bind = bindFound) {
    clearTimeout(searchT);
    F.q = q;
    if (q.trim().length < 2) { F.list = null; F.err = null; bind(); return; }
    searchT = setTimeout(async () => {
      const seq = ++searchSeq;
      try {
        const list = await G.places(q, F === fromFound ? A.c : pos());
        if (seq !== searchSeq) return;
        F.list = list; F.err = null;
      } catch (e) { F.err = e.message; }
      bind();
    }, 300);
  }

  const etaLeft = () => trip.rt ? trip.rt.duration * Math.max(0, 1 - trip.d / trip.rt.total) : 0;
  function nextStep() {
    if (!trip.rt) return '';
    const s = trip.rt.steps.find(x => x.from + x.m > trip.d + 20 && x.text);
    return s ? `${esc(s.text)}${s.from > trip.d ? ` in ${G.km(s.from - trip.d)}` : ''}` : '';
  }
  function liveHTML() {
    const v = src.mode === 'demo' ? G.kmh(trip.v) : src.gps && src.gps.speed != null ? G.kmh(src.gps.speed) : '–';
    return `<div><b>${G.mins(etaLeft())}</b><span>to arrive</span></div><div><b>${G.km(Math.max(0, trip.rt.total - trip.d))}</b><span>left</span></div><div><b>${v}</b><span>km/h now</span></div>`;
  }
  function whereHTML() { return `${here && here.road ? `On <b>${esc(here.road)}</b> · ` : ''}${nextStep() || `to <b>${esc(trip.dest ? trip.dest.name : '')}</b>`}`; }
  function tickUi() {
    if (tab !== 'trip' || !trip.on) return;
    const el = $('#c-sheet');
    if (!el.querySelector('.trip-live')) return;
    el.querySelector('.trip-live').innerHTML = liveHTML();
    el.querySelector('.nextroad').innerHTML = whereHTML();
    const sa = speedAdvice(); speakSpeed(sa);
    const sp = el.querySelector('.speed-adv'); sp.innerHTML = speedLine(sa); sp.hidden = !sa;
  }
  const sugHTML = () => {
    const s = trip.suggest; if (!s) return '';
    const a = s.adv ? advs.get(s.adv) : null;
    return `<div class="sug"><div class="save">➜ ${a ? 'Way round' : 'Faster way'}: ${s.rt.desc ? `via ${esc(s.rt.desc)}, ` : ''}${G.mins(s.rt.duration)} to arrive</div>
      <b>${a ? `Avoids ${esc(a.msg.where || a.msg.title)}` : `Saves ${G.mins(s.saves)}`}</b> <span class="muted2">Dashed green on the map. If you keep your route, SAARTHI turns you round at the closure.</span>
      <div class="btnrow"><button class="btn btn-sm btn-primary" id="s-take">Take it</button><button class="btn btn-sm btn-ghost" id="s-no">No thanks</button></div></div>`;
  };
  function sendReport(kind, note) {
    const p = pos();
    const m = HUB.send('report', { reportId: `rep-${Date.now().toString(36)}`, kind, where: here ? G.roadName(here) : `${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}`, lat: p.lat, lng: p.lng, note: note || '' });
    myReports.set(m.reportId, { msg: m, updates: [] });
    SH.notify({ app: 'SAARTHI', title: 'Sent to traffic control', body: 'You will be told what they do.', kind: 'ok', ms: 5000, sound: false });
    tab = 'alerts'; tabs(); render();
    return m;
  }
  async function goTo(p) { // a place chosen by the assistant: { lat, lng, name }
    if (trip.on) endTrip(false);
    trip.dest = { lat: p.lat, lng: p.lng, name: p.name }; found.list = null; found.q = p.name;
    tab = 'trip'; tabs();
    await replan(); render();
    return trip.rt;
  }
  function render() {
    const el = $('#c-sheet');
    if (tab === 'trip') {
      if (!trip.on) {
        const gpsBtn = src.gps && G.dist(src.gps, A.c) <= 40000;
        el.innerHTML = `<h3>Where to?</h3>
          <div class="seg srcsel"><button data-src="gps" class="${src.mode === 'gps' ? 'on' : ''}"${gpsBtn ? '' : ' disabled'}>My GPS</button><button data-src="demo" class="${src.mode === 'demo' ? 'on' : ''}">Demo drive</button></div>
          <p class="muted2" style="margin:4px 0 8px">${src.mode === 'gps' ? `From your real position (${esc(src.gpsNote)}). The car follows your phone.` : `Type where you start, or tap it on the map. The car drives the real route at today's traffic speed. ${src.gps ? '' : esc(src.gpsNote)}`}</p>
          ${src.mode === 'demo' ? `<label>From<input id="f-q" placeholder="Where do you start? e.g. Film City" autocomplete="off" value="${esc(fromFound.q || (start.set ? start.name : ''))}"></label>
          <div class="places" id="f-list"></div>` : ''}
          <label>To<input id="t-q" placeholder="Search a place, e.g. Sector 18 Metro" autocomplete="off" value="${esc(found.q || (trip.dest ? trip.dest.name : ''))}"></label>
          <div class="places" id="t-list"></div>
          ${trip.rt ? `<p class="nextroad">${trip.rt.desc ? `Via <b>${esc(trip.rt.desc)}</b> · ` : ''}${G.km(trip.rt.total)} · <b>${G.mins(trip.rt.duration)}</b> in today's traffic${trip.rt.delay > 60 ? ` <span class="late">(+${G.mins(trip.rt.delay)} for traffic)</span>` : ''}</p>
            ${trip.options.length > 1 ? `<p class="muted2">${trip.options.length - 1} other way${trip.options.length > 2 ? 's' : ''}: ${trip.options.slice(1).map(r => `${esc(r.desc || 'other')} ${G.mins(r.duration)}`).join(' · ')}</p>` : ''}`
            : trip.dest ? `<p class="nextroad">${src.mode === 'demo' && !start.set ? 'Enter where you start (From) to see the route.' : trip.err ? esc(trip.err) : 'Finding the route in live traffic…'}</p>` : ''}
          ${trip.done ? '<p class="nextroad">✓ You have arrived.</p>' : ''}
          <button class="btn btn-primary" id="t-go"${trip.rt ? '' : ' disabled'}>Start trip</button>`;
        el.querySelectorAll('[data-src]').forEach(b => b.addEventListener('click', () => { src.mode = b.dataset.src; replan(); draw(); render(); }));
        const q = $('#t-q'); q.addEventListener('input', () => search(q.value)); bindFound();
        const fq = $('#f-q'); if (fq) { fq.addEventListener('input', () => search(fq.value, fromFound, bindFrom)); bindFrom(); if (fromFound.list && document.activeElement === document.body) { fq.focus(); fq.setSelectionRange(fq.value.length, fq.value.length); } }
        if (document.activeElement === document.body && found.list) { q.focus(); q.setSelectionRange(q.value.length, q.value.length); }
        $('#t-go').addEventListener('click', startTrip);
      } else {
        const sa = speedAdvice(); speakSpeed(sa);
        const ca = closedAhead();
        el.innerHTML = `<div class="trip-live">${liveHTML()}</div>
          <p class="nextroad">${whereHTML()}</p>
          <p class="speed-adv"${sa ? '' : ' hidden'}>${speedLine(sa)}</p>
          ${sugHTML()}
          ${trip.taken ? `<p class="avoid">✓ You took the suggested route${trip.taken.saves > 60 ? `: saves about <b>${G.mins(trip.taken.saves)}</b>` : ''}</p>` : ''}
          ${ca != null && !trip.suggest ? `<p class="nextroad" style="color:var(--bad-text)"><b>Road closed ${G.km(Math.max(0, ca - trip.d))} ahead.</b></p>` : ''}
          <div class="btnrow">${src.mode === 'demo' ? `<div class="seg speed" title="Demo drive: how fast time runs"><button data-m="1" class="${trip.mul === 1 ? 'on' : ''}">1×</button><button data-m="5" class="${trip.mul === 5 ? 'on' : ''}">5×</button><button data-m="10" class="${trip.mul === 10 ? 'on' : ''}">10×</button></div>` : '<span class="muted2">Following your GPS</span>'}<button class="btn btn-sm btn-ghost" id="t-end">End trip</button></div>`;
        el.querySelectorAll('.speed button').forEach(b => b.addEventListener('click', () => { trip.mul = +b.dataset.m; render(); }));
        $('#t-end').addEventListener('click', () => endTrip(false));
      }
      if (trip.suggest) { $('#s-take').addEventListener('click', () => { const a = advs.get(trip.suggest.adv); if (a) seen(a); takeSuggestion(); }); $('#s-no').addEventListener('click', () => { const a = advs.get(trip.suggest.adv); if (a) seen(a); noThanks(); }); }
    } else if (tab === 'alerts') {
      unread = 0; badge();
      const list = [...advs.values()].filter(a => a.told).sort((x, y) => y.msg.at - x.msg.at);
      const reps = [...myReports.values()].sort((x, y) => y.msg.at - x.msg.at);
      const coming = [...notices.values()].filter(n => n.end >= Date.now()).sort((x, y) => x.start - y.start);
      for (const n of coming) HUB.send('notice-receipt', { noticeId: n.noticeId, seen: true });
      el.innerHTML = (coming.length ? `<h3>Coming up</h3><ul class="feed">${coming.map(n => `<li class="${n.stage === 'cancelled' ? 'done' : 'mine'}">
          <div class="h"><span>Traffic Control · planned</span><span>${new Date(n.start).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })}</span></div>
          <b>${esc(n.title)}</b><p>${esc(n.body)}</p>${n.stage === 'reminder' ? '<span class="tag">Reminder</span>' : n.stage === 'cancelled' ? '<span class="tag" style="background:var(--status-good)">Called off</span>' : ''}</li>`).join('')}</ul><div style="height:14px"></div>` : '')
        + `<h3>Alerts for where you are</h3><ul class="feed">${list.length ? list.map(a => `<li class="${a.cleared ? 'done' : 'mine'}">
          <div class="h"><span>Traffic Control · ${esc(a.msg.name || 'control room')}</span><span>${SH.hhmm(a.msg.at)}</span></div>
          <b>${esc(a.msg.title)}</b><p>${esc(a.cleared ? a.clearText || 'Open again.' : a.msg.body)}</p>
          ${a.cleared ? '<span class="tag" style="background:var(--status-good)">Cleared</span>' : `<span class="tag">${a.onRoute ? 'On your route' : 'Near you'}${a.choice ? ` · ${a.choice === 'reroute' ? 'you took the way round' : 'you kept your route'}` : ''}</span>`}</li>`).join('')
        : '<li class="empty">No traffic advisories for your route or where you are. You get one at the start of a trip if the control room has one on your route, or if you are within 500 m of one.</li>'}</ul>
        ${reps.length ? `<h3 style="margin-top:14px">Your reports</h3><ul class="feed">${reps.map(r => `<li><div class="h"><span>${esc(r.msg.where)}</span><span>${SH.hhmm(r.msg.at)}</span></div><b>${esc((KINDS.find(k => k[0] === r.msg.kind) || [])[2] || r.msg.kind)}</b>
          <p>${esc(r.updates.length ? r.updates[r.updates.length - 1].text : 'Sent to the control room. Waiting for them to look at it.')}</p></li>`).join('')}</ul>` : ''}`;
      for (const a of list) seen(a);
    } else {
      el.innerHTML = `<h3>Report a problem</h3>
        <div class="kinds">${KINDS.map(([k, ic, t]) => `<button data-k="${k}" class="${report.kind === k ? 'on' : ''}"><span>${ic}</span>${t}</button>`).join('')}</div>
        <label>Where<input value="${esc(here ? G.roadName(here) + (here.area && here.road ? `, ${here.area}` : '') : 'Finding your road…')}" disabled></label>
        <label>Details (optional)<input id="r-note" maxlength="120" placeholder="e.g. two cars, left lane blocked"></label>
        <button class="btn btn-primary" id="r-send">Send to traffic control</button>
        <p class="muted2" style="margin-top:8px">Your exact location is sent with the report. The control room sees it on its map.</p>`;
      el.querySelectorAll('button[data-k]').forEach(b => b.addEventListener('click', () => { report.kind = b.dataset.k; render(); }));
      $('#r-send').addEventListener('click', () => sendReport(report.kind, $('#r-note').value.trim()));
    }
  }
  setInterval(() => { $('#p-time').textContent = new Date().toTimeString().slice(0, 5); }, 1000);
  whereAmI(); render();
  window.SAARTHI_CITIZEN = { trip, advs, notices, speedAdvice, pos };
  // for the assistant (voice or typed commands): the same actions as the buttons
  window.SAARTHI_LIVE = {
    role: 'citizen', area: me.area, get map() { return map; }, shapes, trip, pos, here: () => here, KINDS, speedAdvice,
    goTo, start: startTrip, end: () => { if (trip.on) endTrip(false); }, take: () => { const a = trip.suggest && advs.get(trip.suggest.adv); if (a) seen(a); takeSuggestion(); },
    keep: () => { const a = trip.suggest && advs.get(trip.suggest.adv); if (a) seen(a); noThanks(); }, report: sendReport,
    fast: m => { trip.mul = m; render(); }, demo: () => src.mode === 'demo', startSet: () => start.set,
    setStart: p => { start = { lat: p.lat, lng: p.lng, name: p.name, set: true }; fromFound.q = p.name; fromFound.list = null; replan(); draw(); render(); }, closedAhead, eta: () => etaLeft(),
    advs: () => [...advs.values()], notices: () => [...notices.values()], show: t => { tab = t; tabs(); render(); },
  };
})();
