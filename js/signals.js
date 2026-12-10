/* SAARTHI Live: traffic signals, from OpenStreetMap (Google Maps has no signal data).
 *
 * Every signal of the area: mapped in OSM ('osm'), or a crossing of two main roads where OSM has none ('inferred': to be
 * confirmed), or added by an officer on the spot ('survey'). On top of that, the officers' survey: working, not
 * working, blinking amber, or no signal here. The survey is kept by the server across restarts.
 * Used by the controller (map, green requests, ambulance lights) and the police app (signal tab, survey). */
(function () {
  'use strict';
  const HUB = window.SAARTHI_HUB, G = window.SAARTHI_GMAPS;
  const BASE = window.SAARTHI_OSM_SIGNALS || {};
  const STATUS = { working: 'Working', broken: 'Not working', flashing: 'Blinking amber', none: 'No signal here' };
  const SRC = { osm: 'OpenStreetMap', inferred: 'Likely signal (not in OSM yet)', survey: 'Added by an officer' };
  const survey = new Map(); // sigId -> latest survey message
  const added = new Map();  // sigId -> a signal an officer added
  const fns = [];

  function fold(m) {
    if (!m || !m.sigId) return;
    const had = survey.get(m.sigId);
    if (had && had.at > m.at) return;
    survey.set(m.sigId, m);
    if (m.add) added.set(m.sigId, { id: m.sigId, lat: m.add.lat, lng: m.add.lng, name: m.add.name, roads: [m.add.name], src: 'survey', area: m.area });
    fns.forEach(fn => { try { fn(m); } catch (e) { console.error(e); } });
  }
  for (const m of HUB.history('signal-survey')) fold(m);
  HUB.on('signal-survey', fold);

  // the signals of an area, with their survey: { id, lat, lng, name, roads, src, status, checkedBy, checkedAt }
  function list(area, all) {
    const out = (BASE[area] || []).map(s => Object.assign({}, s)).concat([...added.values()].filter(s => s.area === area).map(s => Object.assign({}, s)));
    for (const s of out) {
      const m = survey.get(s.id);
      if (m) { s.status = m.status; s.checkedBy = m.name; s.checkedAt = m.at; s.note = m.note; }
    }
    return all ? out : out.filter(s => s.status !== 'none');
  }
  const confirmed = s => s.src !== 'inferred' || (s.status && s.status !== 'none');
  function label(s) { return s.status ? STATUS[s.status] : s.src === 'inferred' ? 'Not checked yet' : 'Not checked'; }
  // marker colour: green working, red not working, amber blinking, grey with a ring for a likely (unconfirmed) one
  function color(s) { return s.status === 'broken' ? '#dc2626' : s.status === 'flashing' ? '#d97706' : s.src === 'inferred' && !s.status ? '#94a3b8' : '#16a34a'; }
  function icon(g, s, big) {
    const c = color(s), r = big ? 9 : 7, d = r * 2 + 6;
    const ring = s.src === 'inferred' && !s.status ? `stroke-dasharray="3 2"` : '';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${d}" height="${d}" viewBox="0 0 ${d} ${d}"><rect x="${d / 2 - r * 0.62}" y="3" width="${r * 1.24}" height="${d - 6}" rx="${r * 0.5}" fill="#1f2937" stroke="#fff" stroke-width="1.5" ${ring}/><circle cx="${d / 2}" cy="${d / 2}" r="${r * 0.42}" fill="${c}"/></svg>`;
    return { url: 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(svg), anchor: new g.maps.Point(d / 2, d / 2), scaledSize: new g.maps.Size(d, d) };
  }
  // the signals a route passes, in order, with how far along (m) and when (s from now, at the live traffic speed)
  function along(rt, area, within = 30) {
    const out = [];
    for (const s of list(area)) {
      let best = null;
      for (let i = 0; i < rt.path.length - 1; i++) {
        const d = segDist(s, rt.path[i], rt.path[i + 1]);
        if (d.m <= within && (!best || d.m < best.m)) best = { m: d.m, at: rt.cum[i] + d.t * (rt.cum[i + 1] - rt.cum[i]) };
      }
      if (best) out.push(Object.assign(s, { atM: best.at, eta: timeTo(rt, best.at) }));
    }
    return out.sort((a, b) => a.atM - b.atM).filter((s, i, a) => !i || s.atM - a[i - 1].atM > 40);
  }
  function timeTo(rt, m) { // seconds to drive the first m metres, from the live speed of each stretch
    let t = 0;
    for (const iv of rt.iv) { const a = Math.max(iv.from, 0), b = Math.min(iv.to, m); if (b > a) t += (b - a) / iv.ms; if (iv.from >= m) break; }
    return t;
  }
  function segDist(p, a, b) {
    const k = Math.cos(p.lat * Math.PI / 180) * 111320, ky = 110540;
    const ax = (a.lng - p.lng) * k, ay = (a.lat - p.lat) * ky, bx = (b.lng - p.lng) * k, by = (b.lat - p.lat) * ky;
    const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
    const t = L ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L)) : 0;
    return { m: Math.hypot(ax + t * dx, ay + t * dy), t };
  }
  function near(p, area, n = 6, all) { return list(area, all).map(s => Object.assign(s, { away: G.dist(p, s) })).sort((a, b) => a.away - b.away).slice(0, n); }
  function survey_(sig, status, note) {
    return HUB.send('signal-survey', { sigId: sig.id, status, note: note || '', sigName: sig.name, lat: sig.lat, lng: sig.lng });
  }
  function add(p, name) {
    const id = `s-${Date.now().toString(36)}`;
    return HUB.send('signal-survey', { sigId: id, status: 'working', sigName: name, lat: p.lat, lng: p.lng, add: { lat: +p.lat.toFixed(6), lng: +p.lng.toFixed(6), name } });
  }
  window.SAARTHI_SIGNALS = { list, near, along, label, color, icon, confirmed, survey: survey_, add, onChange: fn => fns.push(fn), STATUS, SRC };
})();
