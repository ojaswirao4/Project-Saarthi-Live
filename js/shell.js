/* Shared shell for the three apps: the header (who is logged in, area, link status, theme, log out),
 * in-app notifications, and real browser notifications when the user allows them. */
(function () {
  'use strict';
  const HUB = window.SAARTHI_HUB;
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const ROLE = { citizen: 'Citizen', controller: 'Traffic controller', police: 'Traffic police' };
  const AREA_NAMES = { fco: 'Film City', cp: 'Connaught Place', s62: 'Sector 62', s34: 'Sector 34' };
  const AREA = id => { const n = (window.SAARTHI_NETWORKS || {})[id]; return n ? (n.short || n.name) : AREA_NAMES[id] || id; };

  function header() {
    const el = document.querySelector('.apphead'), me = HUB.session();
    if (!el || !me) return;
    el.innerHTML = `
      <a class="logo" href="index.html" title="SAARTHI">
        <svg viewBox="0 0 32 32" aria-hidden="true"><circle cx="8" cy="8" r="3.2"/><circle cx="24" cy="8" r="3.2"/><circle cx="24" cy="24" r="3.2"/><circle cx="8" cy="24" r="3.2"/><path d="M8 8H24V24H8Z" fill="none" stroke-width="2"/></svg>
        <span>SAARTHI</span>
      </a>
      <span class="role-chip ${me.role}">${ROLE[me.role]}</span>
      <span class="who"><b>${esc(me.name)}</b>${me.detail ? ` · ${esc(me.detail)}` : ''}</span>
      <span class="area-chip">${esc(AREA(me.area))}</span>
      <span class="hub-status" data-hub-status></span>
      <span class="sp"></span>
      ${/history.html$/.test(location.pathname) ? `<button class="btn btn-sm btn-ghost" onclick="window.close()">Close</button>` : `<a class="btn btn-sm btn-ghost" href="history.html?role=${me.role}&name=${encodeURIComponent(me.name)}&area=${me.area}" target="_blank" rel="opener" title="Saved records from the database">History</a>`}
      <button class="icon-btn" id="snd-btn" aria-label="Notification sound on / off" title="Notification sound on / off"></button>
      <button class="icon-btn" id="theme-btn" aria-label="Switch light / dark theme" title="Light / dark">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z"/></svg>
      </button>
      <button class="btn btn-sm btn-ghost" id="logout">Log out</button>`;
    el.querySelector('#logout').addEventListener('click', () => HUB.logout());
    const snd = el.querySelector('#snd-btn');
    const sndIcon = () => { snd.innerHTML = muted()
      ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 5 6 9H2v6h4l5 4zM23 9l-6 6M17 9l6 6"/></svg>'
      : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 5 6 9H2v6h4l5 4zM15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14"/></svg>'; snd.title = muted() ? 'Sound off: click to turn on' : 'Sound on: click to turn off'; };
    sndIcon();
    snd.addEventListener('click', () => { try { localStorage.setItem('saarthi-mute', muted() ? '0' : '1'); } catch (e) {} sndIcon(); });
    el.querySelector('#theme-btn').addEventListener('click', () => {
      const root = document.documentElement;
      const dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
      root.dataset.theme = dark ? 'light' : 'dark';
      try { localStorage.setItem('saarthi-theme-v2', root.dataset.theme); } catch (e) {}
      document.dispatchEvent(new Event('themechange'));
    });
    const st = el.querySelector('[data-hub-status]');
    st.textContent = HUB.server ? 'Linked: this device and the server' : 'Linked: tabs in this browser';
    setTimeout(() => { st.textContent = HUB.server ? 'Linked: this device and the server' : 'Linked: tabs in this browser'; }, 1500);
  }

  // Sound on / off, per browser (the header button)
  const muted = () => { try { return localStorage.getItem('saarthi-mute') === '1'; } catch (e) { return false; } };
  // A short sound for a push notification (no audio file needed).
  let actx = null;
  function chime() {
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      const o = actx.createOscillator(), g = actx.createGain();
      o.type = 'sine'; o.frequency.setValueAtTime(880, actx.currentTime); o.frequency.setValueAtTime(1175, actx.currentTime + 0.12);
      g.gain.setValueAtTime(0.0001, actx.currentTime); g.gain.exponentialRampToValueAtTime(0.18, actx.currentTime + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, actx.currentTime + 0.4);
      o.connect(g); g.connect(actx.destination); o.start(); o.stop(actx.currentTime + 0.42);
    } catch (e) {}
  }

  // A notification: a banner inside the app always; a system notification too when allowed and the tab is not in front.
  // Only the latest one is on screen: a new one replaces the one before (everything stays in the app's lists).
  let missed = 0;
  const recent = new Map(); // the same notification again within 90 s is not shown again
  function notify(opts) {
    const key = opts.tag || `${opts.title}|${opts.body || ''}`; // an advisory is keyed by its own id: a new one always shows
    if (Date.now() - (recent.get(key) || 0) < 90000) return;
    recent.set(key, Date.now());
    const host = document.querySelector(opts.host || '#toasts');
    if (host) {
      const prev = host.querySelectorAll('.push:not(.out)');
      missed = prev.length ? missed + prev.length : 0;
      prev.forEach(x => x.remove());
      const t = document.createElement('div');
      t.className = `push ${opts.kind || ''}`;
      t.innerHTML = `<div class="push-h"><span class="push-app">${esc(opts.app || 'SAARTHI')}</span><span>${missed ? `+${missed} earlier · ` : ''}now</span></div>
        <b>${esc(opts.title)}</b>${opts.body ? `<p>${esc(opts.body)}</p>` : ''}
        ${opts.actions ? `<div class="push-acts">${opts.actions.map((a, i) => `<button class="btn btn-sm${i ? ' btn-ghost' : ' btn-primary'}" data-i="${i}">${esc(a.label)}</button>`).join('')}</div>` : ''}
        <button class="push-x" aria-label="Close" data-x>×</button>`;
      const close = () => { t.classList.add('out'); setTimeout(() => t.remove(), 250); if (!host.querySelector('.push:not(.out)')) missed = 0; };
      t.addEventListener('click', e => {
        if (e.target.closest('[data-x]')) { close(); return; }
        if (e.target.closest('.push-map')) { if (opts.onOpen) opts.onOpen(); return; } // the map: show it, keep the card
        const b = e.target.closest('button[data-i]');
        if (b) opts.actions[+b.dataset.i].fn();
        else if (opts.onOpen) opts.onOpen();
        close();
      });
      host.prepend(t);
      if (opts.render) try { opts.render(t); } catch (e) { console.error(e); } // e.g. a small map of the place
      setTimeout(close, Math.min(opts.ms || 12000, 15000)); // on screen 15 s at most
    }
    // sound only for what needs attention (a red or amber notification), and never when muted
    if (!muted() && opts.sound !== false && (opts.sound === true || opts.kind === 'crit' || opts.kind === 'warn')) chime();
    if ('Notification' in window && Notification.permission === 'granted' && document.hidden) {
      try { const n = new Notification(opts.title, { body: opts.body || '', tag: opts.tag }); n.onclick = () => { window.focus(); if (opts.onOpen) opts.onOpen(); n.close(); }; } catch (e) {}
    }
  }
  function askPermission() {
    if ('Notification' in window && Notification.permission === 'default') try { Notification.requestPermission(); } catch (e) {}
  }

  const ago = at => { const s = Math.round((Date.now() - at) / 1000); return s < 60 ? 'just now' : s < 3600 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`; };
  const hhmm = at => new Date(at).toTimeString().slice(0, 5);

  document.addEventListener('DOMContentLoaded', header);
  window.SAARTHI_SHELL = { esc, notify, askPermission, ago, hhmm, ROLE, AREA, chime };
})();
