/* SAARTHI hub: the link between the three apps (citizen, traffic controller, traffic police).
 *
 * Every app sends small messages: an advisory, a report from the road, a task for an officer, a status update.
 * They travel two ways at once, and each message is handled once whichever way it arrives:
 *  - between tabs of the same browser (BroadcastChannel), so the demo works with the pages opened as files;
 *  - through the local server (tools/serve.py: POST /hub, GET /hub/stream), so a phone on the same Wi-Fi joins in.
 * Messages that matter later (advisories, reports, tasks) are kept, so an app opened later catches up.
 * Presence (where each citizen and officer is) and the live traffic picture are kept only while fresh.
 *
 * The logged-in user is in sessionStorage, one per tab: one browser can run a controller, an officer and
 * several citizens side by side. */
(function () {
  'use strict';
  const LOG_KEY = 'saarthi-hub-log-v1', SESSION_KEY = 'saarthi-session-v1';
  const KEEP = new Set(['advisory', 'advisory-clear', 'report', 'report-update', 'task', 'task-status', 'receipt', 'signal-request', 'signal-reply', 'signal-survey', 'notice', 'plan-notice', 'notice-receipt']);
  const MAX_LOG = 400, MAX_AGE = 12 * 3600 * 1000;
  const handlers = {}, seen = new Set();
  const presence = new Map(); // sender id -> latest presence message
  const traffic = new Map();  // area -> latest traffic snapshot

  // ------------------------------------------------------------------ session
  function session() { try { return JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null'); } catch (e) { return null; } }
  function login(s) {
    s.id = s.id || `${s.role}-${Math.random().toString(36).slice(2, 8)}`;
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(s));
    send('login', {}); // recorded in the database (the role's table)
    return s;
  }
  function logout() { const me = session(); if (me) send('bye', {}); sessionStorage.removeItem(SESSION_KEY); location.href = 'index.html'; }
  // A role page calls this first: back to the login page if nobody (or someone else) is logged in here.
  function require(role) {
    const me = session();
    if (!me || me.role !== role) { location.replace('index.html'); throw new Error('not logged in'); }
    return me;
  }

  // ------------------------------------------------------------------ a fresh demo
  // The server starts each run fresh (and Reset demo data starts a new one). Before anything reads the kept
  // messages, ask the server which run this is (a quick local request): from an older run, they are dropped.
  function forgetDemo() {
    try {
      localStorage.removeItem(LOG_KEY);
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const k = localStorage.key(i);
        if (!/^saarthi-assist-mem-/.test(k)) continue;
        let learned = {};
        try { learned = JSON.parse(localStorage.getItem(k) || '{}').learned || {}; } catch (e) { /* unreadable */ }
        localStorage.setItem(k, JSON.stringify({ learned })); // the assistant forgets the demo, not the names it was taught
      }
    } catch (e) { /* storage blocked */ }
  }
  if (/^https?:$/.test(location.protocol)) {
    try {
      const x = new XMLHttpRequest();
      x.open('GET', 'api/epoch', false); // synchronous on purpose: the pages draw from the kept messages as they load
      x.send();
      const ep = x.status === 200 ? JSON.parse(x.responseText).epoch : null;
      if (ep && localStorage.getItem('saarthi-epoch') !== ep) { forgetDemo(); localStorage.setItem('saarthi-epoch', ep); }
    } catch (e) { /* no server: tabs of this browser only */ }
  }

  // ------------------------------------------------------------------ kept messages
  let log = [];
  try { log = JSON.parse(localStorage.getItem(LOG_KEY) || '[]').filter(m => Date.now() - m.at < MAX_AGE); } catch (e) { log = []; }
  for (const m of log) seen.add(m.id);
  function keep(m) {
    log.push(m);
    if (log.length > MAX_LOG) log = log.slice(-MAX_LOG);
    try { localStorage.setItem(LOG_KEY, JSON.stringify(log)); } catch (e) {}
  }

  // ------------------------------------------------------------------ delivery
  function deliver(m, local) {
    if (!m || !m.id || seen.has(m.id)) return;
    seen.add(m.id);
    if (m.type === 'presence') { presence.set(m.from, m); }
    else if (m.type === 'bye') presence.delete(m.from);
    else if (m.type === 'traffic') { traffic.set(m.area, m); }
    else if (KEEP.has(m.type) && !log.some(x => x.id === m.id)) keep(m);
    if (m.type === 'reset') { log = []; presence.clear(); forgetDemo(); try { localStorage.removeItem('saarthi-epoch'); } catch (e) {} }
    for (const fn of (handlers[m.type] || []).concat(handlers['*'] || [])) { try { fn(m, local); } catch (e) { console.error(e); } }
  }

  const bc = 'BroadcastChannel' in window ? new BroadcastChannel('saarthi-hub') : null;
  if (bc) bc.onmessage = e => deliver(e.data, false);

  let server = false;
  if (/^https?:$/.test(location.protocol)) {
    try {
      const es = new EventSource('hub/stream');
      es.onopen = () => { server = true; setStatus(); };
      es.onmessage = e => { try { deliver(JSON.parse(e.data), false); } catch (err) {} };
      es.onerror = () => { server = false; setStatus(); };
    } catch (e) { server = false; }
  }

  function send(type, data) {
    const me = session() || {};
    const m = Object.assign({ id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`, type, at: Date.now(),
      from: me.id, role: me.role, name: me.name, area: me.area }, data);
    deliver(m, true);
    if (bc) bc.postMessage(m);
    // to the server (and its database) whenever the page is served by it; keepalive: still sent if the page is leaving
    if (/^https?:$/.test(location.protocol)) fetch('hub', { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(m) }).catch(() => {});
    return m;
  }
  function on(type, fn) { (handlers[type] = handlers[type] || []).push(fn); }
  // Kept messages of a type (oldest first), for drawing a page that opens after they were sent.
  function history(type) { return log.filter(m => m.type === type); }
  function people(role, area) {
    const now = Date.now(), out = [];
    for (const [id, m] of presence) {
      if (now - m.at > 12000) { presence.delete(id); continue; }
      if ((!role || m.role === role) && (!area || m.area === area)) out.push(m);
    }
    return out;
  }
  function reset() { send('reset', {}); }

  // A small "connected" badge any page can show: how the apps are linked right now.
  function setStatus() {
    const el = document.querySelector('[data-hub-status]');
    if (el) el.textContent = server ? 'Linked: this device and the server' : 'Linked: tabs in this browser';
  }
  document.addEventListener('DOMContentLoaded', setStatus);

  window.SAARTHI_HUB = { session, login, logout, require, send, on, history, people, traffic, presence, reset, get server() { return server; } };
})();
