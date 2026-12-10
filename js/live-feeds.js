/* SAARTHI Live: live traffic data from TomTom on the controller's map.
 *
 * The server (tools/live_feeds.py) checks the area's main roads every few minutes (spaced to last TomTom's free monthly calls) while someone from it is online:
 * the speed now against the usual speed on each road (Traffic Flow), and the jams, crashes, closures and road works
 * TomTom knows of (Traffic Incidents). Here they are drawn on the map, and the serious ones are listed in the Live tab
 * with the controller's usual actions: show, send the nearest officer, close the road with an advisory. */
(function () {
  'use strict';
  const HUB = window.SAARTHI_HUB, SH = window.SAARTHI_SHELL, C = window.SAARTHI_CONTROL_API, L = () => window.SAARTHI_LIVE;
  if (!HUB || !C) return;
  const area = C.area, esc = SH.esc, $ = s => document.querySelector(s);
  const clock = t => new Date(t).toTimeString().slice(0, 5);
  const ago = t => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m === 1 ? '1 min ago' : `${m} min ago`; };
  const secs = s => (s >= 60 ? `${Math.round(s / 60)} min` : `${s} s`);

  const GM = window.SAARTHI_GMAPS, HOME = (GM.AREAS[area] || {}).c, SHORT = (GM.AREAS[area] || {}).short || 'here';
  const NEAR = 3000;
  const away = p => (HOME ? GM.dist(HOME, p) : 0);
  const S = { flow: null, inc: null, tiles: null, problem: '', on: true, hidden: new Set(), logged: new Set() };
  const lines = [], pins = [];
  let info = null;

  // ------------------------------------------------------------ how bad
  const ratio = s => (s.free ? s.cur / s.free : 1);
  const colour = r => (r >= 0.8 ? '#16a34a' : r >= 0.6 ? '#f59e0b' : r >= 0.35 ? '#dc2626' : '#7f1d1d');
  const word = r => (r >= 0.8 ? 'moving normally' : r >= 0.6 ? 'slow' : r >= 0.35 ? 'jammed' : 'nearly stopped');
  const MAG = { 1: 'Slow traffic', 2: 'Queuing traffic', 3: 'Stationary traffic' };
  // a traffic cone (roadworks), drawn here so it needs no image file
  const CONE = 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 26 26">'
    + '<path d="M3 22.5h20" stroke="#fff" stroke-width="4" stroke-linecap="round"/><path d="M3 22.5h20" stroke="#7c2d12" stroke-width="2.4" stroke-linecap="round"/>'
    + '<path d="M13 2.5 L20 21.5 H6 Z" fill="#f97316" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/>'
    + '<path d="M10.2 10h5.6l1.3 3.6H8.9z M8.2 15.4h9.6l1.1 3.1H7.1z" fill="#fff"/></svg>');
  const REASON = { Crash: 'crash', Flooding: 'waterlogging', 'Road works': 'works', 'Road closed': 'other', 'Broken-down vehicle': 'other', 'Lane closed': 'works' };
  const title = it => (it.kind === 'Jam' ? MAG[it.mag] || 'Jam' : it.kind);
  const route = it => (it.from && it.to && it.from !== it.to ? `${it.from} → ${it.to}` : it.from || it.to || 'in the area');
  const serious = it => it.kind !== 'Jam' || it.mag >= 3 || (it.mag === 2 && (it.delay || 0) >= 120);

  // what needs the controller: crashes, closures, flooding, stationary jams, and roads at under 40% of their usual speed
  function alerts() {
    const out = [];
    for (const it of (S.inc && S.inc.items) || []) {
      if (!serious(it) || S.hidden.has('i:' + it.id)) continue;
      const d = away(it);
      out.push({ key: 'i:' + it.id, sev: it.kind === 'Jam' ? it.mag : 5, d, head: `${title(it)}: ${route(it)}`,
        line: [it.delay ? `${secs(it.delay)} delay` : '', it.len ? `${GM.km(it.len)} long` : '', d > 1500 ? `${GM.km(d)} from ${SHORT}` : `in ${SHORT}`, it.desc && it.desc !== title(it) ? it.desc : ''].filter(Boolean).join(' · '),
        lat: it.lat, lng: it.lng, pts: it.pts, close: it.kind !== 'Jam', reason: REASON[it.kind] || 'other', where: route(it), what: title(it) });
    }
    for (const s of (S.flow && S.flow.segs) || []) {
      const r = ratio(s), k = 's:' + s.road + ':' + s.pts[0].join(',');
      if (r >= 0.4 || (s.conf || 0) < 0.6 || S.hidden.has(k)) continue;
      const mid = s.pts[Math.floor(s.pts.length / 2)];
      out.push({ key: k, sev: r < 0.25 ? 4 : 3, d: 0, head: `${s.road}: ${s.cur} km/h, usually ${s.free}`, line: `Traffic ${word(r)} on this stretch`,
        lat: mid[0], lng: mid[1], pts: s.pts, close: false, where: s.road, what: 'Heavy jam' });
    }
    if (S.flow) for (const s of S.flow.segs) if (s.closed && !S.hidden.has('c:' + s.road)) {
      const mid = s.pts[Math.floor(s.pts.length / 2)];
      out.push({ key: 'c:' + s.road, sev: 6, d: 0, head: `${s.road}: closed`, line: 'TomTom shows this road closed', lat: mid[0], lng: mid[1], pts: s.pts, close: true, reason: 'other', where: s.road, what: 'Road closed' });
    }
    // this area and 3 km around it first, the worst first; then the rest of the city, the worst and nearest first
    return out.sort((a, b) => ((a.d > NEAR) - (b.d > NEAR)) || (b.sev - a.sev) || (a.d - b.d));
  }

  // ------------------------------------------------------------ the Live tab
  function html() {
    const k = window.SAARTHI_FEEDS_INFO || {};
    if (!S.flow && !S.inc && !S.tiles) return S.problem ? `<h3>Live from TomTom</h3><ul class="feed"><li class="empty">${esc(S.problem)}</li></ul>` : '';
    const all = alerts(), near = all.filter(a => a.d <= NEAR), list = (near.length ? near : all).slice(0, 6), at = (S.flow || S.tiles || S.inc).at;
    const segs = (S.flow && S.flow.segs) || [];
    const slow = segs.filter(s => ratio(s) < 0.6).length;
    const city = (S.tiles || S.inc || {}).regionName || '';
    const stopped = S.tiles ? S.tiles.segs.filter(x => x.l < 0.35).length : 0;
    return `<h3>Live from TomTom ${near.length ? `<span class="qn">${near.length}</span>` : ''}</h3>
      <p class="feed-src">${SHORT}: ${segs.length} main roads measured, ${slow ? `<b>${slow}</b> slow or jammed` : 'none slow'}.${S.tiles ? ` All of ${esc(city)}: ${S.tiles.measured.toLocaleString('en-IN')} road stretches measured, <b>${S.tiles.segs.length}</b> slow${stopped ? ` (${stopped} nearly stopped)` : ''}, ${S.inc ? S.inc.items.length : 0} incidents.` : ''} Checked ${clock(at)} (${ago(at)}), every ${Math.round(((S.flow && S.flow.every) || 300) / 60)} min (keeps within TomTom's free monthly calls)${S.problem ? ` · <span class="warn">${esc(S.problem)}</span>` : ''}</p>
      <ul class="feed">${list.length ? list.map(a => `<li class="mine tt" data-tt="${esc(a.key)}"><div class="h"><span>TomTom live</span><span>${clock(at)}</span></div>
        <b>${esc(a.head)}</b>${a.line ? `<p>${esc(a.line)}</p>` : ''}
        <div class="acts"><button class="btn btn-sm btn-primary" data-a="officer">Send nearest officer</button>${a.close ? '<button class="btn btn-sm" data-a="adv">Close road + advisory</button>' : ''}<button class="btn btn-sm btn-ghost" data-a="map">Show</button><button class="btn btn-sm btn-ghost" data-a="x">Hide</button></div></li>`).join('')
        : `<li class="empty">No crash, closure or stopped traffic in or near ${SHORT} right now.</li>`}</ul>
      ${all.length > list.length ? `<p class="feed-src">${near.length > list.length ? `${near.length - list.length} more near ${SHORT}, and ` : ''}${all.length - near.length} more across ${esc(city || 'the city')}: the dots on the map (zoom out to see the whole city).</p>` : ''}`;
  }
  function bind(el) {
    const list = alerts();
    el.querySelectorAll('li[data-tt]').forEach(li => {
      const a = list.find(x => x.key === li.dataset.tt);
      if (!a) return;
      li.querySelectorAll('button[data-a]').forEach(b => b.addEventListener('click', () => {
        const act = b.dataset.a, api = L();
        if (act === 'map') { if (api) api.showAt({ lat: a.lat, lng: a.lng }, 17); }
        else if (act === 'officer') { if (api) api.sendOfficerTo(a.where, a.lat, a.lng, a.what, `${a.head} (TomTom live data). Check and manage the traffic there.`); }
        else if (act === 'adv') { if (api && a.pts.length) api.closeStretch(toLL(a.pts[0]), toLL(a.pts[a.pts.length - 1]), { reason: a.reason, mins: 60 }); }
        else { S.hidden.add(a.key); C.rerenderLive && C.rerenderLive(); }
      }));
    });
  }
  const toLL = p => ({ lat: p[0], lng: p[1] });

  // ------------------------------------------------------------ the map
  function draw() {
    const map = C.map, gm = window.google && window.google.maps;
    if (!map || !gm) return;
    if (!info) info = new gm.InfoWindow();
    lines.forEach(l => l.setMap(null)); lines.length = 0;
    pins.forEach(p => p.setMap(null)); pins.length = 0;
    if (!S.on) return;
    const click = (e, htmlText) => {
      const p = { lat: e.latLng.lat(), lng: e.latLng.lng() };
      if (window.SAARTHI_CONTROL && window.SAARTHI_CONTROL.picking && window.SAARTHI_CONTROL.picking()) { window.SAARTHI_CONTROL.click(p); return; }
      info.setContent(htmlText); info.setPosition(p); info.open({ map });
    };
    for (const s of (S.flow && S.flow.segs) || []) {
      const r = ratio(s), path = s.pts.map(toLL), at = S.flow.at;
      const txt = `<b>${esc(s.road)}</b><br>${s.cur} km/h now, usually ${s.free} km/h (${word(r)})${s.tt && s.ftt ? `<br>${secs(s.tt)} to drive this stretch, usually ${secs(s.ftt)}` : ''}<br><small>TomTom live · ${clock(at)}</small>`;
      lines.push(new gm.Polyline({ map, path, strokeColor: '#ffffff', strokeOpacity: 0.9, strokeWeight: 9, zIndex: 11, clickable: false }));
      const l = new gm.Polyline({ map, path, strokeColor: colour(r), strokeOpacity: 0.95, strokeWeight: 5, zIndex: 12 });
      l.addListener('click', e => click(e, txt));
      lines.push(l);
    }
    for (const t of (S.tiles && S.tiles.segs) || []) { // all of the city: every road at under 75% of its usual speed
      const txt = `<b>${t.l < 0.35 ? 'Nearly stopped' : t.l < 0.6 ? 'Jammed' : 'Slow'}</b> · ${esc(t.t.toLowerCase())}<br>Traffic at about ${Math.round(t.l * 100)}% of its usual speed<br><small>TomTom live · ${clock(S.tiles.at)}</small>`;
      const l = new gm.Polyline({ map, path: t.p.map(toLL), strokeColor: colour(t.l), strokeOpacity: 0.85, strokeWeight: t.l < 0.35 ? 5 : 4, zIndex: 10 });
      l.addListener('click', e => click(e, txt));
      lines.push(l);
    }
    for (const it of (S.inc && S.inc.items) || []) {
      if (it.kind === 'Jam' && it.mag < 2) continue;
      const col = it.kind === 'Jam' ? (it.mag >= 3 ? '#7f1d1d' : '#dc2626') : '#b45309';
      const works = it.kind === 'Road works' || it.kind === 'Lane closed'; // roadworks: a traffic cone, as Google shows them
      const mk = new gm.Marker({ map, position: { lat: it.lat, lng: it.lng }, zIndex: 35, title: `${title(it)} (TomTom)`,
        icon: works ? { url: CONE, scaledSize: new gm.Size(26, 26), anchor: new gm.Point(13, 24) }
          : { path: gm.SymbolPath.CIRCLE, scale: 7, fillColor: col, fillOpacity: 1, strokeColor: '#ffffff', strokeWeight: 2 } });
      const txt = `<b>${esc(title(it))}</b><br>${esc(route(it))}${it.delay ? `<br>${secs(it.delay)} delay` : ''}${it.desc && it.desc !== title(it) ? `<br>${esc(it.desc)}` : ''}<br><small>TomTom live · ${clock(S.inc.at)}</small>`;
      mk.addListener('click', () => { info.setContent(txt); info.open({ map, anchor: mk }); });
      pins.push(mk);
    }
  }

  // the switch over the map, next to "Show vehicles"
  function control() {
    const host = $('.veh-ctl') || $('.lc-map');
    if (!host || $('#tt-on')) return;
    const b = document.createElement('button');
    b.className = 'btn btn-sm btn-primary'; b.id = 'tt-on'; b.textContent = 'Live speeds: on';
    b.title = 'Speeds on the main roads and incidents, from TomTom, checked every few minutes (spaced so TomTom\'s free monthly calls last the month)';
    b.addEventListener('click', () => { S.on = !S.on; b.textContent = `Live speeds: ${S.on ? 'on' : 'off'}`; b.classList.toggle('btn-primary', S.on); draw(); });
    host.insertBefore(b, host.firstChild);
  }

  // ------------------------------------------------------------ data from the server
  function logNew() {
    for (const a of alerts()) {
      if (S.logged.has(a.key) || a.d > 3000) continue; // the log: only what is in or near this area
      S.logged.add(a.key);
      if (C.log) C.log(`TomTom: ${a.head}`);
    }
  }
  function update() { draw(); logNew(); if (C.rerenderLive) C.rerenderLive(); }
  const got = m => {
    if (m.area !== area && !(m.areas || []).includes(area)) return;
    if (m.type === 'live-flow' && (!S.flow || m.at >= S.flow.at)) { S.flow = m; S.problem = ''; }
    else if (m.type === 'live-tiles' && (!S.tiles || m.at >= S.tiles.at)) S.tiles = m;
    else if (m.type === 'live-incidents' && (!S.inc || m.at >= S.inc.at)) S.inc = m;
    else return;
    update();
  };
  HUB.on('live-flow', got);
  HUB.on('live-incidents', got);
  HUB.on('live-tiles', got);
  fetch(`api/feeds/latest?area=${encodeURIComponent(area)}`).then(r => r.json()).then(list => list.forEach(got)).catch(() => {}); // sent before this page was listening
  HUB.on('live-feed-status', m => { if (m.area === area || (m.areas || []).includes(area)) { S.problem = m.text; if (C.rerenderLive) C.rerenderLive(); } });
  fetch('api/feeds').then(r => r.json()).then(k => {
    window.SAARTHI_FEEDS_INFO = k;
    if (!k.tomtom) { S.problem = 'TomTom is off: add TOMTOM_API_KEY to keys.env.'; if (C.rerenderLive) C.rerenderLive(); }
  }).catch(() => {});
  const wait = setInterval(() => { if (C.map && window.google) { clearInterval(wait); control(); draw(); } }, 500);
  setInterval(() => { if (C.rerenderLive) C.rerenderLive(true); }, 60000); // "checked … min ago"

  // for the assistant: the live speed on a road said by name
  function speedOn(name) {
    const n = String(name || '').toLowerCase();
    const segs = ((S.flow && S.flow.segs) || []).filter(s => s.road.toLowerCase().includes(n) || n.includes(s.road.toLowerCase()));
    if (!segs.length) return null;
    const worst = segs.slice().sort((a, b) => ratio(a) - ratio(b))[0];
    return { road: worst.road, cur: worst.cur, free: worst.free, word: word(ratio(worst)), at: S.flow.at };
  }
  window.SAARTHI_FEEDS = { html, bind, alerts, speedOn, state: S, draw, toggle: v => { S.on = v == null ? !S.on : v; const b = $('#tt-on'); if (b) { b.textContent = `Live speeds: ${S.on ? 'on' : 'off'}`; b.classList.toggle('btn-primary', S.on); } draw(); } };
})();
