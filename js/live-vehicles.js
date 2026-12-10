/* SAARTHI Live: vehicles on the controller's Google map, from historical data.
 *
 * Google gives speeds (the traffic colours) but no vehicles. With "Vehicles" on, SAARTHI's simulator runs the area's
 * OpenStreetMap roads in step with the clock, with the typical traffic for this hour: demand calibrated to Google's
 * historical ("typical") travel times on each area at 6 AM, 9 AM and 1 PM. Every car, bike, auto, bus and truck is
 * drawn on the map, coloured by its speed. It is an estimate of what is on the road at this time of day, not a count:
 * clearly labelled as simulated. */
(function () {
  'use strict';
  const S = window.SAARTHI, C = window.SAARTHI_CONTROL_API, SH = window.SAARTHI_SHELL;
  if (!S || !C || !(window.SAARTHI_NETWORKS || {})[C.area]) return;
  const $ = s => document.querySelector(s);
  const wallT = () => { const d = new Date(); return d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds() + d.getMilliseconds() / 1000; };
  const W = { car: 1.8, tw: 0.8, auto: 1.4, erick: 1.3, bus: 2.5, truck: 2.4, ev: 2, vip: 2 };
  const COL = { go: '#1d4ed8', slow: '#ea580c', stop: '#7f1d1d' }; // not Google's traffic greens and reds, so they stand out on them

  let sim = null, on = false, overlay = null, cv = null, ctx = null, building = false, count = 0;
  const net = S.networkById ? S.networkById(C.area) : window.SAARTHI_NETWORKS[C.area];
  const [lat0, lon0] = net.center, kx = Math.cos(lat0 * Math.PI / 180) * 111320, ky = 110540, hw = net.size.w / 2, hh = net.size.h / 2;
  const ll = (x, y) => ({ lat: lat0 - (y - hh) / ky, lng: lon0 + (x - hw) / kx });

  // the switch and the label, over the map
  const box = document.createElement('div');
  box.className = 'veh-ctl';
  box.innerHTML = '<button class="btn btn-sm" id="veh-on">Show vehicles</button><span id="veh-note" hidden></span>';
  $('.lc-map').appendChild(box);
  $('#veh-on').addEventListener('click', () => toggle(!on));

  function toggle(v) {
    on = v;
    $('#veh-on').textContent = on ? 'Hide vehicles' : 'Show vehicles';
    $('#veh-on').classList.toggle('btn-primary', on);
    $('#veh-note').hidden = !on;
    if (!on) { if (ctx) ctx.clearRect(0, 0, cv.width, cv.height); return; }
    if (!overlay) setup();
    if (!sim && !building) build();
    requestAnimationFrame(frame);
  }
  function note(t) { $('#veh-note').textContent = t; }

  function build() { // a fresh simulation at the time of day now, warmed up so the roads already carry traffic
    building = true; note('Loading the typical traffic for this hour…');
    setTimeout(() => {
      sim = new S.Sim({ mode: 'adaptive', seed: 7, startHour: wallT() / 3600, warmup: true, network: C.area });
      building = false; closures();
    }, 50);
  }
  function setup() {
    const map = C.map, gm = window.google.maps;
    cv = document.createElement('canvas'); cv.className = 'veh-canvas';
    ctx = cv.getContext('2d');
    overlay = new gm.OverlayView();
    overlay.onAdd = () => { map.getDiv().appendChild(cv); };
    overlay.draw = () => {};
    overlay.onRemove = () => cv.remove();
    overlay.setMap(map);
  }

  let lastNote = 0;
  function frame() {
    if (!on) return;
    requestAnimationFrame(frame);
    if (!sim || !overlay || !overlay.getProjection()) return;
    // keep the simulation on the clock (a few steps a frame); far behind (tab hidden a long time): start again
    const target = wallT(), t0 = performance.now();
    if (target - sim.t > 900 || sim.t - target > 60) { sim = null; build(); return; }
    while (sim.t + S.DT <= target && performance.now() - t0 < 12) sim.step();
    draw();
    if (performance.now() - lastNote > 1000) {
      lastNote = performance.now();
      note(`${count.toLocaleString('en-IN')} vehicles · simulated from typical traffic at ${new Date().toTimeString().slice(0, 5)} (historical Google travel times), on the mapped main roads`);
    }
  }
  function draw() {
    const map = C.map, div = map.getDiv(), pr = overlay.getProjection(), dpr = window.devicePixelRatio || 1;
    const w = div.clientWidth, h = div.clientHeight;
    if (cv.width !== w * dpr || cv.height !== h * dpr) { cv.width = w * dpr; cv.height = h * dpr; cv.style.width = `${w}px`; cv.style.height = `${h}px`; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    count = 0;
    if (map.getZoom() < 14) { for (const L of sim.linkList) for (const a of L.lane) count += a.length; return; }
    // network metres -> screen pixels: an affine map from three projected points (the area is small enough)
    const o = pr.fromLatLngToContainerPixel(ll(0, 0)), px = pr.fromLatLngToContainerPixel(ll(1000, 0)), py = pr.fromLatLngToContainerPixel(ll(0, 1000));
    const ax = (px.x - o.x) / 1000, ay = (px.y - o.y) / 1000, bx = (py.x - o.x) / 1000, by = (py.y - o.y) / 1000;
    ctx.setTransform(dpr * ax, dpr * ay, dpr * bx, dpr * by, dpr * o.x, dpr * o.y);
    const mpp = 1 / Math.hypot(ax, ay), minL = 8 * mpp, minW = 4 * mpp; // keep each vehicle a few pixels at any zoom
    const buckets = { go: [], slow: [], stop: [] };
    const put = (veh, cx, cy, ux, uy, vmax) => {
      const r = veh.v / Math.min(veh.v0 || 11, vmax || 11);
      buckets[r < 0.15 ? 'stop' : r < 0.5 ? 'slow' : 'go'].push(cx, cy, ux, uy, Math.max(veh.len, minL), Math.max(W[veh.type] || 1.8, minW));
    };
    for (const L of sim.linkList) {
      for (let li = 0; li < L.lanes; li++) {
        for (const veh of L.lane[li]) {
          count++;
          let [cx, cy] = S.lanePoint(L, li, veh.pos - veh.len / 2);
          const f = S.frameAt(L, veh.pos - veh.len / 2), side = S.sideOffset(veh) * L.lw;
          if (side) { cx += f[3] * side; cy -= f[2] * side; }
          put(veh, cx, cy, f[2], f[3], L.vmax);
        }
      }
    }
    for (const j of sim.isects) for (const veh of j.box) {
      count++;
      const b = veh.box, u = Math.min(1, b.s / b.len), [cx, cy] = S.bezPoint(b.p0, b.p1, b.p2, u), [tx, ty] = S.bezTangent(b.p0, b.p1, b.p2, u);
      put(veh, cx, cy, tx, ty, 11);
    }
    for (const k of Object.keys(buckets)) {
      const a = buckets[k]; if (!a.length) continue;
      ctx.fillStyle = COL[k]; ctx.beginPath();
      for (let i = 0; i < a.length; i += 6) {
        const cx = a[i], cy = a[i + 1], ux = a[i + 2], uy = a[i + 3], hl = a[i + 4] / 2, hw2 = a[i + 5] / 2;
        ctx.moveTo(cx + ux * hl - uy * hw2, cy + uy * hl + ux * hw2); ctx.lineTo(cx + ux * hl + uy * hw2, cy + uy * hl - ux * hw2);
        ctx.lineTo(cx - ux * hl + uy * hw2, cy - uy * hl - ux * hw2); ctx.lineTo(cx - ux * hl - uy * hw2, cy - uy * hl + ux * hw2); ctx.closePath();
      }
      ctx.fill();
      ctx.lineWidth = 1.2 * mpp; ctx.strokeStyle = '#ffffff'; ctx.stroke();
    }
  }
  // ------------------------------------------------------------------ roads closed now: closed in the simulation too
  // Each advisory's stretch (lat/lng from the map) is matched to the simulated roads it lies along (ground level),
  // and closed there, so the simulated drivers turn back or go round as they would.
  const HUB = window.SAARTHI_HUB, closedNow = new Map(); // advId -> advisory
  let handles = [];
  const xy = p => [(p.lng - lon0) * kx + hw, -(p.lat - lat0) * ky + hh];
  function segD(p, a, b) { const dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy, t = L ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L)) : 0; return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy); }
  function linksAlong(path) { // the simulated roads that run along the stretch: most of their length close to it, in line with it
    const P = path.map(xy), one = P.length === 1, tol = one ? 35 : 18, out = [];
    const nearest = q => { // distance to the stretch, and the stretch's direction there
      if (one) return { d: Math.hypot(q[0] - P[0][0], q[1] - P[0][1]), u: null };
      let best = { d: Infinity, u: null };
      for (let i = 1; i < P.length; i++) { const d = segD(q, P[i - 1], P[i]); if (d < best.d) { const dx = P[i][0] - P[i - 1][0], dy = P[i][1] - P[i - 1][1], n = Math.hypot(dx, dy) || 1; best = { d, u: [dx / n, dy / n] }; } }
      return best;
    };
    for (const L of sim.linkList) {
      if (L.level || L.kind === 'entry' || L.kind === 'exit' || !L.pts || L.pts.length < 2) continue;
      let n = 0, ok = 0;
      for (let i = 1; i < L.pts.length; i++) { // samples every ~8 m along the link
        const a = L.pts[i - 1], b = L.pts[i], len = Math.hypot(b[0] - a[0], b[1] - a[1]), k = Math.max(1, Math.round(len / 8)), ux = (b[0] - a[0]) / (len || 1), uy = (b[1] - a[1]) / (len || 1);
        for (let j = 0; j < k; j++) {
          const q = [a[0] + (b[0] - a[0]) * (j + 0.5) / k, a[1] + (b[1] - a[1]) * (j + 0.5) / k], m = nearest(q);
          n++; if (m.d <= tol && (!m.u || Math.abs(m.u[0] * ux + m.u[1] * uy) > 0.8)) ok++;
        }
      }
      if (n && ok / n >= 0.75) out.push(L.id);
    }
    return out;
  }
  function closures() {
    if (!sim) return;
    for (const h of handles) sim.removeScenario(h);
    handles = [];
    const now = Date.now(), midnight = new Date().setHours(0, 0, 0, 0);
    for (const a of closedNow.values()) {
      if (a.until && a.until < now) continue;
      const ids = linksAlong(a.path); if (!ids.length) continue;
      const until = a.until ? (a.until - midnight) / 3600e3 : sim.t / 3600 + 12;
      handles.push(sim.addScenario({ preloaded: true, closures: [{ links: ids, from: sim.t / 3600 - 0.01, until, label: a.title, where: a.where }] }, 0));
    }
  }
  const advIn = m => { if (m.area === C.area && !m.info && (m.path || []).length) { closedNow.set(m.advId, m); closures(); } };
  for (const m of HUB.history('advisory')) advIn(m);
  for (const m of HUB.history('advisory-clear')) closedNow.delete(m.advId);
  HUB.on('advisory', advIn);
  HUB.on('advisory-clear', m => { if (closedNow.delete(m.advId)) closures(); });

  window.SAARTHI_VEHICLES = { linksAlong: p => linksAlong(p), get handles() { return handles; }, toggle, get sim() { return sim; }, get count() { return count; } };
})();
