/* SAARTHI Live: Google Maps for the three apps.
 *
 * Everything here is live: the map and its traffic layer (Maps JavaScript API), driving routes in today's traffic with
 * the traffic along each one (Routes API), place search (Places API, New) and the road at a point (Geocoding API).
 * The Routes, Places and Geocoding requests go through the local server (tools/serve.py), which holds the key.
 * Positions come from the device's GPS; a "demo drive" moves the car along the real route at the live traffic speed.
 *
 * Coordinates are {lat, lng} everywhere. */
(function () {
  'use strict';

  // The areas of the login page: where the map opens and which control room a message belongs to.
  const AREAS = {
    fco: { name: 'Film City, Noida', short: 'Film City', c: { lat: 28.5709, lng: 77.3138 } },
    cp: { name: 'Connaught Place, New Delhi', short: 'Connaught Place', c: { lat: 28.6304, lng: 77.2177 } },
    s62: { name: 'Sector 62, Noida', short: 'Sector 62', c: { lat: 28.6240, lng: 77.3647 } },
    s34: { name: 'Sector 34, Noida', short: 'Sector 34', c: { lat: 28.5838, lng: 77.3597 } },
  };

  // ------------------------------------------------------------------ geometry (no library needed)
  const R = 6371008.8, rad = d => d * Math.PI / 180;
  function dist(a, b) { // metres
    const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  function heading(a, b) {
    const y = Math.sin(rad(b.lng - a.lng)) * Math.cos(rad(b.lat));
    const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lng - a.lng));
    return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
  }
  // distance from p to the segment a-b (metres), on a local flat projection (fine at city scale)
  function segDist(p, a, b) {
    const k = Math.cos(rad(p.lat)) * 111320, ky = 110540;
    const ax = (a.lng - p.lng) * k, ay = (a.lat - p.lat) * ky, bx = (b.lng - p.lng) * k, by = (b.lat - p.lat) * ky;
    const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
    let t = L ? -(ax * dx + ay * dy) / L : 0; t = Math.max(0, Math.min(1, t));
    return Math.hypot(ax + t * dx, ay + t * dy);
  }
  function decode(str) { // Google's encoded polyline
    const out = []; let i = 0, lat = 0, lng = 0;
    while (i < str.length) {
      for (const which of [0, 1]) {
        let b, shift = 0, res = 0;
        do { b = str.charCodeAt(i++) - 63; res |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
        const d = res & 1 ? ~(res >> 1) : res >> 1;
        if (which === 0) lat += d; else lng += d;
      }
      out.push({ lat: lat / 1e5, lng: lng / 1e5 });
    }
    return out;
  }
  const secs = s => (s ? parseFloat(String(s)) : 0);

  // A route from the Routes API, ready to drive along: the path, the distance along it at every point, the traffic on
  // each stretch, and the speed the car moves at on each stretch so that the whole trip takes Google's time in traffic.
  const FACTOR = { NORMAL: 1, SLOW: 0.45, TRAFFIC_JAM: 0.18 };
  function shape(r) {
    const path = decode(r.polyline.encodedPolyline), cum = [0];
    for (let i = 1; i < path.length; i++) cum.push(cum[i - 1] + dist(path[i - 1], path[i]));
    const total = cum[cum.length - 1] || 1;
    const iv = ((r.travelAdvisory || {}).speedReadingIntervals || []).map(x => ({ a: x.startPolylinePointIndex || 0, b: x.endPolylinePointIndex || path.length - 1, speed: x.speed || 'NORMAL' }));
    if (!iv.length) iv.push({ a: 0, b: path.length - 1, speed: 'NORMAL' });
    const duration = secs(r.duration) || total / 8, statik = secs(r.staticDuration) || duration;
    // time = sum(len / (v * f)) = duration  ->  v = sum(len / f) / duration
    let w = 0;
    for (const x of iv) { x.from = cum[x.a]; x.to = cum[x.b]; w += (x.to - x.from) / FACTOR[x.speed]; }
    const v = Math.max(1.5, w / duration);
    for (const x of iv) x.ms = v * FACTOR[x.speed]; // metres per second on this stretch
    const steps = [];
    for (const leg of r.legs || []) for (const s of leg.steps || []) {
      const ins = s.navigationInstruction || {};
      steps.push({ text: (ins.instructions || '').replace(/\s*\n\s*/g, ' · '), man: ins.maneuver || '', m: s.distanceMeters || 0 });
    }
    let acc = 0; for (const s of steps) { s.from = acc; acc += s.m; }
    return { path, cum, total, iv, duration, statik, delay: Math.max(0, duration - statik), desc: r.description || '', steps, v };
  }
  // where the car is after d metres along the route
  function at(rt, d) {
    d = Math.max(0, Math.min(rt.total, d));
    let lo = 0, hi = rt.cum.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (rt.cum[m] <= d) lo = m; else hi = m; }
    const a = rt.path[lo], b = rt.path[hi], seg = rt.cum[hi] - rt.cum[lo], t = seg ? (d - rt.cum[lo]) / seg : 0;
    return { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t, i: lo, heading: heading(a, b) };
  }
  // the route still ahead after d metres (from the car's exact spot): the line shows only what is left to drive
  const ahead = (rt, d) => { const p = at(rt, d); return [{ lat: p.lat, lng: p.lng }, ...rt.path.slice(p.i + 1)]; };
  // A closed road, the same in every app: dark red on a white edge with white crosses along it, so it never looks like
  // a jam on Google's traffic layer. An ambulance's road: purple, no crosses. Returns one thing to show or hide.
  function closedLine(gm, map, path, o = {}) {
    const col = o.info ? '#7c3aed' : '#b91c1c', w = o.w || 8, z = o.z || 20;
    const edge = new gm.Polyline({ map, path, strokeColor: '#ffffff', strokeOpacity: 1, strokeWeight: w + 5, clickable: false, zIndex: z });
    const line = new gm.Polyline({ map, path, strokeColor: col, strokeOpacity: 1, strokeWeight: w, clickable: false, zIndex: z + 1,
      icons: o.info ? [] : [{ icon: { path: 'M -1,-1 1,1 M 1,-1 -1,1', strokeColor: '#ffffff', strokeOpacity: 1, strokeWeight: 2, scale: Math.max(2, w / 3) }, offset: '18px', repeat: '40px' }] });
    return { setMap(m) { edge.setMap(m); line.setMap(m); }, setPath(p) { edge.setPath(p); line.setPath(p); } };
  }
  const stretchAt = (rt, d) => rt.iv.find(x => d >= x.from && d <= x.to) || rt.iv[rt.iv.length - 1];
  // how far along the route a point is (the nearest place on it), and how far off it
  function along(rt, p, fromD) {
    let best = { d: 0, off: Infinity };
    const start = fromD ? Math.max(0, rt.cum.findIndex(c => c >= fromD - 150)) : 0;
    for (let i = start; i < rt.path.length - 1; i++) {
      const a = rt.path[i], b = rt.path[i + 1], off = segDist(p, a, b);
      if (off < best.off) {
        const seg = rt.cum[i + 1] - rt.cum[i], da = dist(a, p), db = dist(b, p);
        const t = seg ? Math.max(0, Math.min(1, (da * da - db * db + seg * seg) / (2 * seg * seg))) : 0;
        best = { d: rt.cum[i] + t * seg, off };
      }
    }
    return best;
  }
  // does a path (a closure) touch the route ahead of fromD? Returns the distance along the route where it starts
  function hits(rt, pts, fromD = 0, tol = 25) {
    if (!pts || !pts.length) return null;
    for (let i = Math.max(0, rt.cum.findIndex(c => c >= fromD)); i < rt.path.length - 1; i++) {
      for (let j = 0; j < pts.length; j++) {
        const q = pts[j], q2 = pts[j + 1];
        const off = q2 ? Math.min(segDist(rt.path[i], q, q2), segDist(rt.path[i + 1], q, q2)) : segDist(q, rt.path[i], rt.path[i + 1]);
        if (off < tol) return rt.cum[i];
      }
    }
    return null;
  }
  // shortest distance from a point to a path (metres)
  function near(p, pts) {
    if (!pts || !pts.length) return Infinity;
    if (pts.length === 1) return dist(p, pts[0]);
    let m = Infinity; for (let i = 0; i < pts.length - 1; i++) m = Math.min(m, segDist(p, pts[i], pts[i + 1]));
    return m;
  }
  // a path thinned to at most n points (for messages)
  function thin(pts, n = 60) {
    if (pts.length <= n) return pts.map(p => ({ lat: +p.lat.toFixed(6), lng: +p.lng.toFixed(6) }));
    const out = []; for (let i = 0; i < n; i++) { const p = pts[Math.round(i * (pts.length - 1) / (n - 1))]; out.push({ lat: +p.lat.toFixed(6), lng: +p.lng.toFixed(6) }); }
    return out;
  }

  // ------------------------------------------------------------------ the server's Google requests
  const j = r => r.json().then(o => { if (!r.ok) throw new Error(o.error || `HTTP ${r.status}`); return o; });
  async function routes(from, to, opts = {}) {
    const o = await fetch('api/route', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: [from.lat, from.lng], to: [to.lat, to.lng], alternatives: !!opts.alternatives, via: (opts.via || []).map(p => [p.lat, p.lng]), heading: opts.heading }) }).then(j);
    return (o.routes || []).map(shape);
  }
  const places = (q, near) => fetch(`api/places?q=${encodeURIComponent(q)}${near ? `&lat=${near.lat}&lng=${near.lng}` : ''}`).then(j).then(o => o.places || []);
  const place = id => fetch(`api/place?id=${encodeURIComponent(id)}`).then(j);
  // the places of a kind nearest a point, nearest first (each with lat, lng): e.g. nearby('hospital', p, 'AIIMS')
  const nearby = (type, p, q) => fetch(`api/nearby?type=${encodeURIComponent(type)}&lat=${p.lat}&lng=${p.lng}${q ? `&q=${encodeURIComponent(q)}` : ''}`).then(j).then(o => o.places || []);
  const roadCache = new Map();
  function road(p) {
    const k = `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`;
    if (!roadCache.has(k)) roadCache.set(k, fetch(`api/road?lat=${p.lat}&lng=${p.lng}`).then(j).catch(() => ({})));
    return roadCache.get(k);
  }
  const roadName = o => (o && (o.road || (o.area && `the road in ${o.area}`))) || 'the road here';

  // ------------------------------------------------------------------ the map (Maps JavaScript API)
  const config = fetch('api/config').then(r => r.json()).catch(() => ({ maps: false }));
  let gReady = null;
  function google() {
    if (gReady) return gReady;
    gReady = config.then(cfg => new Promise((ok, fail) => {
      if (!cfg.maps) { fail(new Error('nokey')); return; }
      if (window.google && window.google.maps) { ok(window.google); return; }
      window.__saarthiMaps = () => ok(window.google);
      window.gm_authFailure = () => { document.dispatchEvent(new CustomEvent('maps-auth-failed')); };
      const s = document.createElement('script');
      s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(cfg.mapsKey)}&v=weekly&language=en&region=IN&loading=async&callback=__saarthiMaps`;
      s.async = true; s.onerror = () => fail(new Error('load'));
      document.head.appendChild(s);
    }));
    return gReady;
  }
  const DARK = [{ elementType: 'geometry', stylers: [{ color: '#1d2331' }] }, { elementType: 'labels.text.fill', stylers: [{ color: '#9aa6b8' }] },
    { elementType: 'labels.text.stroke', stylers: [{ color: '#1d2331' }] }, { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#2c3446' }] },
    { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#14273d' }] }, { featureType: 'poi', elementType: 'geometry', stylers: [{ color: '#222a3a' }] }];
  const isDark = () => document.documentElement.dataset.theme === 'dark';
  // A Google map with the live traffic layer, in an element. Shows a clear message when there is no key.
  async function map(el, center, zoom = 15, opts = {}) {
    try {
      const g = await google();
      const m = new g.maps.Map(el, Object.assign({ center, zoom, clickableIcons: false, gestureHandling: 'greedy', fullscreenControl: false,
        streetViewControl: false, mapTypeControl: !!opts.mapType, mapTypeControlOptions: { position: g.maps.ControlPosition.TOP_LEFT },
        zoomControl: !opts.noZoom, styles: isDark() ? DARK : null }, opts.map || {}));
      const traffic = new g.maps.TrafficLayer(); traffic.setMap(m);
      m.traffic = traffic;
      document.addEventListener('themechange', () => m.setOptions({ styles: isDark() ? DARK : null }));
      return m;
    } catch (e) {
      const nokey = e.message === 'nokey';
      el.innerHTML = `<div class="nomap"><b>${nokey ? 'Google Maps is not set up yet' : 'Google Maps could not load'}</b>
        <p>${nokey ? 'Add your key to <code>keys.env</code> in the project folder as <code>GOOGLE_MAPS_API_KEY=…</code>, then restart the server (Start-Demo.bat) and reload this page.' : 'Check the internet connection, and that the Maps JavaScript API is enabled for the key.'}</p></div>`;
      throw e;
    }
  }
  document.addEventListener('maps-auth-failed', () => {
    for (const el of document.querySelectorAll('.gmap')) {
      const n = document.createElement('div'); n.className = 'nomap';
      n.innerHTML = '<b>Google refused the key</b><p>Enable the Maps JavaScript API for it in Google Cloud, check billing is on, and that the key allows this site (http://localhost:8767/*).</p>';
      el.appendChild(n);
    }
  });

  // A round marker drawn as an SVG icon (no Map ID needed): a coloured dot, or an arrow for a moving car.
  function icon(g, kind, color, rot = 0) {
    const svg = kind === 'car'
      ? `<svg xmlns="http://www.w3.org/2000/svg" width="34" height="34" viewBox="0 0 34 34"><circle cx="17" cy="17" r="15" fill="${color}" fill-opacity=".18"/><g transform="rotate(${Math.round(rot)} 17 17)"><path d="M17 6 25 26 17 21 9 26z" fill="${color}" stroke="#fff" stroke-width="2" stroke-linejoin="round"/></g></svg>`
      : kind === 'flag'
        ? `<svg xmlns="http://www.w3.org/2000/svg" width="30" height="36" viewBox="0 0 30 36"><path d="M15 35s11-11.6 11-20A11 11 0 0 0 4 15c0 8.4 11 20 11 20z" fill="${color}" stroke="#fff" stroke-width="2"/><circle cx="15" cy="15" r="4.2" fill="#fff"/></svg>`
        : `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 22 22"><circle cx="11" cy="11" r="8" fill="${color}" stroke="#fff" stroke-width="3"/></svg>`;
    const size = kind === 'car' ? 34 : kind === 'flag' ? 30 : 22, h = kind === 'flag' ? 36 : size;
    return { url: 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(svg), scaledSize: new g.maps.Size(size, h), anchor: new g.maps.Point(size / 2, kind === 'flag' ? h : size / 2) };
  }

  // ------------------------------------------------------------------ the device's position
  // Real GPS when the browser gives it (it asks the user once); otherwise null, and the app uses a demo position.
  function gps(onPos, onErr) {
    if (!('geolocation' in navigator)) { onErr && onErr('This browser has no location.'); return () => {}; }
    const id = navigator.geolocation.watchPosition(
      p => onPos({ lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy, speed: p.coords.speed, heading: p.coords.heading, at: p.timestamp }),
      e => onErr && onErr(e.code === 1 ? 'Location is blocked for this site: allow it in the address bar to use your real position.' : 'No GPS fix yet.'),
      { enableHighAccuracy: true, maximumAge: 3000, timeout: 20000 });
    return () => navigator.geolocation.clearWatch(id);
  }

  const kmh = ms => Math.round(ms * 3.6);
  const mins = s => { const m = Math.round(s / 60); return m < 60 ? `${Math.max(1, m)} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };
  const km = m => (m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`);

  window.SAARTHI_GMAPS = { AREAS, google, map, icon, routes, places, place, nearby, road, roadName, gps, dist, heading, near, hits, along, at, ahead, closedLine, stretchAt, thin, decode, kmh, mins, km, FACTOR };
})();
