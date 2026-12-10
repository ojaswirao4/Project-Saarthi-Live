/* SAARTHI Live Assistant: give instructions by voice (or by typing) instead of clicking through the forms.
 * One assistant for all three apps (controller, police, citizen), on the live Google map.
 * Speech to text: Deepgram (when the server has its key; every role), else Whisper offline on this computer, else the
 * browser's own speech service. English (India) or Hindi. Read aloud: ElevenLabs in the citizen app (an Indian voice;
 * the driver listens instead of looking), else the browser's Indian voice. Understanding: multilingual-e5 offline.
 * Nothing that changes the roads or reaches the public happens without a "yes": the assistant fills the form, shows
 * it, and asks first. */
(function () {
  'use strict';
  const HUB = window.SAARTHI_HUB, SH = window.SAARTHI_SHELL;
  const me = HUB && HUB.session();
  if (!me) return;
  const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
  const esc = SH.esc;

  // ------------------------------------------------------------------ text: Hindi to Latin, fuzzy road names
  const CONS = { 'क': 'k', 'ख': 'kh', 'ग': 'g', 'घ': 'gh', 'ङ': 'n', 'च': 'ch', 'छ': 'chh', 'ज': 'j', 'झ': 'jh', 'ञ': 'n', 'ट': 't', 'ठ': 'th', 'ड': 'd', 'ढ': 'dh', 'ण': 'n', 'त': 't', 'थ': 'th', 'द': 'd', 'ध': 'dh', 'न': 'n', 'प': 'p', 'फ': 'f', 'ब': 'b', 'भ': 'bh', 'म': 'm', 'य': 'y', 'र': 'r', 'ल': 'l', 'व': 'v', 'श': 'sh', 'ष': 'sh', 'स': 's', 'ह': 'h', 'क़': 'q', 'ख़': 'kh', 'ग़': 'g', 'ज़': 'z', 'फ़': 'f', 'ड़': 'r', 'ढ़': 'rh' };
  const VOW = { 'अ': 'a', 'आ': 'aa', 'इ': 'i', 'ई': 'ee', 'उ': 'u', 'ऊ': 'oo', 'ए': 'e', 'ऐ': 'ai', 'ओ': 'o', 'औ': 'au', 'ऋ': 'ri' };
  const MAT = { 'ा': 'aa', 'ि': 'i', 'ी': 'ee', 'ु': 'u', 'ू': 'oo', 'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', 'ृ': 'ri' };
  function translit(s) {
    s = s.normalize('NFC').replace(/[०-९]/g, d => String('०१२३४५६७८९'.indexOf(d)));
    let out = '';
    const ch = [...s];
    for (let i = 0; i < ch.length; i++) {
      const c = ch[i], nx = ch[i + 1];
      if (CONS[c] != null) {
        const two = nx === '़' && CONS[c + nx] != null ? CONS[c + nx] : CONS[c];
        if (nx === '़') i++;
        const n2 = ch[i + 1];
        out += two + (MAT[n2] != null || n2 === '्' ? '' : (n2 && /[ऀ-ॿ]/.test(n2) && n2 !== 'ं' && n2 !== 'ँ' ? 'a' : n2 === 'ं' || n2 === 'ँ' ? 'a' : ''));
      } else if (VOW[c] != null) out += VOW[c];
      else if (MAT[c] != null) out += MAT[c];
      else if (c === 'ं' || c === 'ँ') out += 'n';
      else if (c === 'ः') out += 'h';
      else if (c === '्' || c === '़') out += '';
      else if (c === '।') out += ' ';
      else out += c;
    }
    return out;
  }
  // number words → digits, and a plain lower-case Latin form of what was said
  const NUM = { one: 1, ek: 1, two: 2, do: 2, three: 3, teen: 3, tin: 3, four: 4, chaar: 4, char: 4, five: 5, paanch: 5, panch: 5, ten: 10, das: 10, fifteen: 15, pandrah: 15, twenty: 20, bees: 20, thirty: 30, tees: 30, fourty: 40, forty: 40, fortyfive: 45, sixty: 60, saath: 60, ninety: 90, nabbe: 90 };
  const skel = w => w.replace(/y$/, 'i').replace(/ph/g, 'f').replace(/w/g, 'v').replace(/[aeiouh]/g, '').replace(/(.)\1+/g, '$1');
  // English words said in Hindi come back in Devanagari ("एडवाइजरी"): map them back by their consonants
  const LOAN = { dvjr: 'advisory', dvzr: 'advisory', mbln: 'ambulance', mblns: 'ambulance', klj: 'close', klz: 'close', rprt: 'report', strt: 'start', trp: 'trip', ksdnt: 'accident', krs: 'crash', krsh: 'crash', sgnl: 'signal', grn: 'green', pls: 'police', fsr: 'officer', ffsr: 'officer', drft: 'draft', snd: 'send', stlt: 'satellite', sttlt: 'satellite', vtrlgng: 'waterlogging', prkng: 'parking', hsptl: 'hospital', tsk: 'task', lrt: 'alert', lrts: 'alerts', mp: 'map', rd: 'road', rod: 'road', rt: 'route', tvrds: 'towards', nr: 'near', lft: 'lift', ys: 'yes', hstr: 'history' };
  function norm(s) {
    const dev = /[ऀ-ॿ]/.test(String(s));
    let t = translit(String(s)).toLowerCase().replace(/[’'`]/g, '').replace(/[^a-z0-9×\s]/g, ' ').replace(/\s+/g, ' ').trim();
    if (dev) t = t.split(' ').map(w => LOAN[skel(w)] || w.replace(/aa/g, 'a').replace(/ee/g, 'i').replace(/oo/g, 'u')).join(' '); // paanee → pani, naheen → nahin
    return t;
  }
  const ALIAS = w => { const k = skel(w); return /^(lt|ltnt|lftnt|lfnt|lnt|lftn)$/.test(k) ? 'lt' : /^(vjndr|vjnt|vjy|bjndr|vjynth|vjnth|vjnd)$/.test(k) ? 'vjynt' : /^(prmr|tppr|tpr|thpr|tbr|pr)$/.test(k) ? 'tpr' : k; }; // names the browser often mishears
  const GENERIC = new Set(['mrg', 'rd', 'rod', 'th', 'f', 'nd', 'twrds', 'tvrds', 'tvrd', 'n', 's', '', 'ne', 'nw', 'se', 'sv', 'e', 'stn', 'mtr', 'ln', 'ctr', 'dg', 't', 'nr', 'b', 'frm', 'tv', 'g', 'dg']);
  const tokens = s => norm(s).split(' ').filter(Boolean).map(ALIAS);
  function lev(a, b) {
    if (Math.abs(a.length - b.length) > 2) return 9;
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    return d[a.length][b.length];
  }
  // by sound: letters the speech model mixes up count as one (g/j/k/s, d/t, p/b/f/v, m/n), so "Vigiant" is
  // "Vijyant", "Grayson" is "Agrasen", "Dodgery" is "Dadri"
  const CMDW = new Set('close closed closing band karo kar do crash accident send bhejo bhej take me to go near at by the a an on in of for from hour hours minute minutes min one two three half because due please report advisory show draft all lanes lane yes no ok okay is it this that there here and then with water logging waterlogging protest jam ke ki ka se par pe liye ghante ghanta minat'.split(' '));
  const PH = w => w.replace(/[bpfv]/g, 'b').replace(/[cgjkqsxz]/g, 'k').replace(/[dt]/g, 'd').replace(/[mn]/g, 'm').replace(/[yw]/g, '').replace(/(.)\1+/g, '$1');
  const same = (a, b) => a === b || (a.length >= 3 && b.length >= 3 && lev(a, b) <= (a.length >= 5 ? 1 : 0)) || (a.length >= 4 && b.length >= 4 && (a.startsWith(b) || b.startsWith(a)))
    || (a.length >= 3 && b.length >= 3 && (() => { const p = PH(a), q = PH(b); return p === q || (p.length >= 5 && q.length >= 5 && lev(p, q) <= 1); })()); // one sound off only in longer words: "Kidzania" is not "Agrasen"
  // how well a name (a road, a place) is named in what was said: share of its own words said, in order
  function score(said, name) {
    const ws = norm(said).split(' ').filter(w => w && !CMDW.has(w)), nt = tokens(name).filter(t => !GENERIC.has(t));
    // a common word ("marg", "road", "near") never stands in for a name's own word: "Tulsi Marg" is not "Maharaja"
    const gen = ws.map(w => GENERIC.has(ALIAS(w))), st = ws.map((w, i) => (gen[i] ? '\u0000' : ALIAS(w)));
    const pr = ws.slice(0, -1).map((w, i) => (gen[i] || gen[i + 1] ? '\u0000' : ALIAS(w + ws[i + 1]))); // a name heard as two words: "agra sen", "maha raja"
    if (!nt.length) return { s: 0 };
    let hit = 0, order = 0, last = -1, first = -1;
    const used = new Set(); // each word heard counts for one word of the name
    for (const t of nt) {
      let k = st.findIndex((x, i) => !used.has(i) && same(x, t) && i > last - 3), two = false;
      if (k < 0) { k = pr.findIndex((x, i) => !used.has(i) && !used.has(i + 1) && same(x, t) && i > last - 3); two = k >= 0; }
      if (k >= 0) { hit++; used.add(k); if (two) used.add(k + 1); if (k > last) order++; if (first < 0) first = k; last = k; }
    }
    return { s: hit / nt.length + order * 0.01, hit, first };
  }
  function best(said, items, name = x => x.name, min = 0.5) {
    let top = null;
    for (const it of items) {
      let r = score(said, name(it));
      for (const a of it.alt || []) { const q = score(said, a); if (q.s > r.s) r = q; } // its other names: Hindi, short forms
      if (r.s >= min && (!top || r.s > top.r.s + 1e-9 || (Math.abs(r.s - top.r.s) < 1e-9 && r.hit > top.r.hit))) top = { it, r };
    }
    return top ? top.it : null;
  }
  // "for 2 hours", "aadha ghanta", "90 minutes" → minutes
  function minutesIn(t) {
    t = t.replace(/\b(one|ek|two|do|three|teen|tin|four|chaar|char|five|paanch|panch|ten|das|fifteen|pandrah|twenty|bees|thirty|tees|forty|fourty|sixty|saath|ninety|nabbe)\b/g, w => NUM[w]);
    if (/\b(half an hour|aadha ghant|adha ghant|aadhe ghant|half hour)/.test(t)) return 30;
    if (/\b(dedh|derh) ghant/.test(t)) return 90;
    if (/\b(dhai|dhaai) ghant/.test(t)) return 150;
    let m = t.match(/(\d+(?:\.\d+)?)\s*(hours?|hrs?|ghante|ghanta|ghanton|ghante)/);
    if (m) return Math.round(+m[1] * 60);
    m = t.match(/(\d+)\s*(minutes?|mins?|min|minat|minute)/);
    if (m) return +m[1];
    if (/\b(an|one|1) hour\b|\bghante (ke )?liye|\bek ghant/.test(t)) return 60;
    return null;
  }
  // the time said, exactly: a time the list does not have (45 min) is added to it; outside 5 min-10 h, the nearest
  const closest = (sel, v) => {
    if (v >= 5 && v <= 600 && ![...sel.options].some(o => +o.value === v)) {
      const add = document.createElement('option'); add.value = String(v); add.textContent = `${v} min`;
      const next = [...sel.options].find(o => +o.value > v); sel.insertBefore(add, next || null);
    }
    const o = [...sel.options].reduce((a, b) => (Math.abs(+b.value - v) < Math.abs(+a.value - v) ? b : a)); sel.value = o.value; sel.dispatchEvent(new Event('change', { bubbles: true })); return +o.value;
  };
  const setSel = (sel, value) => { sel.value = value; sel.dispatchEvent(new Event('change', { bubbles: true })); };
  const clickText = (sel, re) => { const b = $$(sel).find(x => re.test(x.textContent.trim()) && !x.disabled && x.offsetParent !== null); if (b) b.click(); return b; };
  const YES = /^(yes|yeah|yep|ya|ok|okay|okey|sure|confirm|confirmed|do it|go ahead|proceed|haan|han|ha|haa|ji|ji haan|theek hai|thik hai|bilkul|kar do|karo|send it|bhej do|bhejo)\b/;
  const NO = /^(no|nope|cancel|stop|dont|do not|nahi|nahin|na|mat|ruko|rehne do|rahne do)\b/;
  const RHI = { Waterlogging: 'जलभराव', Protest: 'धरना', Procession: 'जुलूस', 'Road works': 'सड़क का काम', 'VIP movement': 'वीआईपी मूवमेंट', Other: 'अन्य' };
  const REASONS = [['Waterlogging', /water|paani|pani|flood|jal|baarish|barish|rain/], ['Protest', /protest|dharna|andolan|strike|hadtal|hartal/], ['Procession', /procession|juloos|julus|rally|yatra|shobha/], ['Road works', /road ?works?|repair|construction|digging|kaam|marammat|khudai/], ['VIP movement', /vip|minister|convoy|mantri/]];

  // ------------------------------------------------------------------ the panel
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  let lang = 'en-IN';
  try { lang = localStorage.getItem('saarthi-assist-lang') || 'en-IN'; } catch (e) { /* storage blocked */ }
  let rec = null, listening = false, pending = null;
  const panel = document.createElement('div');
  panel.className = 'assist'; panel.hidden = true;
  panel.innerHTML = `<div class="assist-h"><b>SAARTHI Assistant</b>
      <div class="seg assist-lang" role="group" aria-label="Language"><button data-l="en-IN">EN</button><button data-l="hi-IN">हिंदी</button></div>
      <button class="push-x" data-close aria-label="Close">×</button></div>
    <div class="assist-log" aria-live="polite"></div>
    <div class="assist-in">
      <button class="assist-mic" title="Speak a command" aria-label="Speak a command"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg></button>
      <input placeholder="Speak, or type a command…" aria-label="Command">
    </div>
    <div class="assist-status" hidden></div>
    <div class="assist-level" hidden><span class="assist-micname">Microphone…</span><b><i></i></b></div>
    <div class="assist-ex"></div>`;
  const log = panel.querySelector('.assist-log'), input = panel.querySelector('input'), micBtn = panel.querySelector('.assist-mic');
  function line(who, text, cls) {
    const last = log.lastElementChild;
    if (who === 'bot' && last && last.classList.contains('bot') && last.textContent === text) return last; // no repeats
    const p = document.createElement('p'); p.className = `al ${who} ${cls || ''}`; p.textContent = text;
    log.appendChild(p); while (log.children.length > 30) log.firstChild.remove();
    log.scrollTop = log.scrollHeight;
    return p;
  }
  const muted = () => { try { return localStorage.getItem('saarthi-mute') === '1'; } catch (e) { return false; } };
  function say(text, cls) { line('bot', text, cls); remember('bot', text); return speakOnly(text); }
  // ------------------------------------------------------------------ memory
  // Kept in this browser (localStorage, per role), so it lasts across reloads: the conversation, the last road talked
  // about ("close it", "usko kholo"), the last incident, what was done, and names taught ("Agra road means …").
  const MEM_KEY = `saarthi-assist-mem-${me.role}`;
  const blankMem = () => ({ chat: [], road: null, inc: null, done: [], learned: {}, events: [] }); // events: the last incidents, however logged
  const mem = (() => { try { return Object.assign(blankMem(), JSON.parse(localStorage.getItem(MEM_KEY) || '{}')); } catch (e) { return blankMem(); } })();
  function saveMem() { mem.chat = mem.chat.slice(-40); mem.done = mem.done.slice(-30); try { localStorage.setItem(MEM_KEY, JSON.stringify(mem)); } catch (e) { /* storage blocked */ } }
  const areaNow = () => me.area;
  if (HUB) HUB.on('reset', () => { const learned = mem.learned; Object.assign(mem, blankMem(), { learned }); saveMem(); log.innerHTML = ''; });
  function remember(who, text) { if (text) { mem.chat.push({ who, text: String(text), t: Date.now() }); saveMem(); } }
  const hhmm = t => new Date(t).toTimeString().slice(0, 5);
  // ------------------------------------------------------------------ cloud voice (optional, keys in keys.env on the server)
  // ElevenLabs reads aloud in the citizen app (a driver listens instead of looking); Deepgram turns everyone's
  // speech into text (controller, citizen, police); only the citizen app talks back. Without keys, or offline, the browser's voice and the offline speech model are used.
  const cloud = { tts: false, stt: false };
  fetch('api/voice', { cache: 'no-store' }).then(r => (r.ok ? r.json() : {})).then(v => { cloud.tts = !!v.tts; cloud.stt = !!v.stt; }).catch(() => {});
  const cloudTTS = () => me.role === 'citizen' && cloud.tts;
  const cloudSTT = () => cloud.stt; // Deepgram hears everyone: controller, citizen and police
  const forSpeech = t => String(t).replace(/[➜✓]/g, '').replace(/[→·]/g, ',').replace(/\s*×\s*/g, ' and ').replace(/\s+/g, ' ').trim();
  let voiceAudio = null;
  const ttsCache = new Map();
  function stopVoice() {
    try { speechSynthesis.cancel(); } catch (e) { /* no voice */ }
    if (voiceAudio) { try { voiceAudio.pause(); } catch (e) { /* stopped */ } voiceAudio = null; }
  }
  async function elevenSpeak(text) {
    let url = ttsCache.get(text);
    if (!url) {
      const r = await fetch('api/tts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      url = URL.createObjectURL(await r.blob());
      ttsCache.set(text, url);
    }
    stopVoice();
    const a = voiceAudio = new Audio(url);
    await new Promise((ok, no) => { a.onended = ok; a.onpause = ok; a.onerror = () => no(new Error('audio')); a.play().catch(no); });
  }
  function speakOnly(text) {
    if (me.role !== 'citizen' || muted()) return Promise.resolve(); // only the citizen's phone talks (the driver cannot look); the controller and police read

    const t = forSpeech(text);
    if (cloudTTS()) return elevenSpeak(t).catch(err => { console.warn('ElevenLabs:', err.message); return browserSpeak(t); });
    return browserSpeak(t);
  }
  // the browser's list of voices arrives a moment after the page opens: wait for it (at most 2 s)
  const voicesReady = !('speechSynthesis' in window) ? Promise.resolve() : new Promise(ok => {
    if (speechSynthesis.getVoices().length) return ok();
    speechSynthesis.addEventListener('voiceschanged', () => ok(), { once: true });
    setTimeout(ok, 2000);
  });
  // Indian voices only, a woman's first: Edge's Neerja (English) / Swara (Hindi), Windows' Heera / Kalpana, then any
  // Indian voice. An English text with no Indian English voice is read by the Hindi voice (still an Indian accent).
  function indianVoice(hi) {
    const vs = speechSynthesis.getVoices(), FEMALE = /neerja|swara|heera|kalpana|ananya|aarohi|female|google/i, MALE = /ravi|hemant|prabhat|madhur|aarav|kunal|\bmale\b/i;
    const of = l => vs.filter(x => x.lang.replace('_', '-').toLowerCase() === l && !MALE.test(x.name)).sort((a, b) => /natural|online/i.test(b.name) - /natural|online/i.test(a.name));
    const pick = l => of(l).find(x => FEMALE.test(x.name)); // an Indian woman's voice only (never Ravi or Hemant)
    return hi ? pick('hi-in') || pick('en-in') : pick('en-in') || pick('hi-in');
  }
  async function browserSpeak(text) {
    if (!('speechSynthesis' in window)) return;
    await voicesReady;
    return new Promise(done => {
    try {
      stopVoice();
      const u = new SpeechSynthesisUtterance(text), hi = /[ऀ-ॿ]/.test(text);
      const v = indianVoice(hi);
      if (!v) { console.warn('No Indian voice in this browser: open the app in Microsoft Edge (Neerja / Swara voices).'); return done(); }
      u.voice = v;
      u.lang = v.lang; u.rate = hi ? 1 : 1.05;
      u.onend = u.onerror = () => done();
      speechSynthesis.speak(u);
      setTimeout(done, 15000);
    } catch (e) { done(); }
    });
  }
  function setLang(l) {
    lang = l; if (typeof voskModel === 'function' && !panel.hidden) voskModel(l); try { localStorage.setItem('saarthi-assist-lang', l); } catch (e) { /* storage blocked */ }
    panel.querySelectorAll('.assist-lang button').forEach(b => b.classList.toggle('on', b.dataset.l === l));
    if (rec) rec.lang = l;
  }
  // the microphone's sound level while listening (a bar that moves when you speak) and which microphone it is
  let meter = null;
  async function startMeter() {
    stopMeter();
    const bar = panel.querySelector('.assist-level i'), name = panel.querySelector('.assist-micname');
    panel.querySelector('.assist-level').hidden = false;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const track = stream.getAudioTracks()[0];
      name.textContent = `Microphone: ${track && track.label ? track.label : 'default'}`;
      const ac = new (window.AudioContext || window.webkitAudioContext)(), an = ac.createAnalyser();
      an.fftSize = 512; ac.createMediaStreamSource(stream).connect(an);
      const buf = new Uint8Array(an.fftSize);
      meter = { stream, ac, peak: 0, raf: 0 };
      const tick = () => {
        an.getByteTimeDomainData(buf);
        let m = 0; for (const v of buf) m = Math.max(m, Math.abs(v - 128));
        meter.peak = Math.max(meter.peak, m);
        bar.style.width = `${Math.min(100, m * 1.6)}%`;
        meter.raf = requestAnimationFrame(tick);
      };
      tick();
    } catch (e) { name.textContent = 'Microphone: not available (blocked or none connected)'; }
  }
  function stopMeter() {
    if (!meter) return;
    cancelAnimationFrame(meter.raf); meter.stream.getTracks().forEach(t => t.stop()); try { meter.ac.close(); } catch (e) { /* closed */ }
    const peak = meter.peak; meter = null;
    panel.querySelector('.assist-level').hidden = true;
    return peak;
  }
  // One press of the mic = one listening session of up to 20 s. The browser's speech engine stops after a second of
  // silence (or has a hiccup); within the session it is simply started again, quietly, until something is said.
  const SESSION_MS = 20000;
  let session = null, live = null;
  function endSession() { const peak = stopMeter() || 0; session = null; micBtn.classList.remove('on'); if (live && live.classList.contains('interim')) live.remove(); live = null; return peak; }
  function listenBrowser(retry, o = {}) {
    if (!SR) { say('Voice is not available in this browser: use Chrome or Edge, or type the command.'); input.focus(); return; }
    if (!retry) {
      if (session || listening) { if (session) session.stopped = true; try { rec.stop(); } catch (e) { /* stopped */ } endSession(); return; } // a second press stops it
      session = { start: Date.now(), stopped: false, auto: !!o.auto };
      startMeter();
    }
    if (!session) return;
    stopVoice(); // never listen over its own voice
    rec = new SR(); rec.lang = lang; rec.interimResults = true;
    rec.maxAlternatives = retry || /Edg\//.test(navigator.userAgent) ? 1 : 5; // Edge's speech service refuses more than one guess
    rec.continuous = false; // continuous mode makes Edge fail with a "network" error
    let got = false, err = null;
    rec.onstart = () => { listening = true; micBtn.classList.add('on'); if (!live) live = line('me', '…listening, speak now', 'interim'); };
    rec.onresult = e => {
      const r = e.results[e.results.length - 1];
      let t = r[0].transcript;
      live.textContent = t;
      if (r.isFinal && !t.trim()) { live.textContent = '…listening, speak now'; return; } // silence comes back as an empty result
      if (r.isFinal) {
        // the speech engine's guesses: take the one that names the most real roads / places of this map
        const alts = [...r].map(a => a.transcript).filter(x => x.trim());
        const fit = x => namesIn(x).reduce((s, n) => s + n.s, 0);
        t = alts.reduce((a, b) => (fit(b) > fit(a) + 0.2 ? b : a), alts[0] || t);
        got = true; live.classList.remove('interim'); rec.stop();
        live.textContent = t;
        const ns = namesIn(t);
        if (ns.length) { const h = document.createElement('span'); h.className = 'al-heard'; h.textContent = `≈ ${ns.map(n => n.name).join(' · ')}`; live.appendChild(h); }
        live = null; endSession();
        handle(t, true);
      }
    };
    rec.onerror = e => { err = e.error; };
    rec.onend = () => {
      listening = false;
      if (got || !session) return;
      if (err === 'not-allowed' || err === 'service-not-allowed') { endSession(); say(L('The microphone is blocked. Click the lock icon in the address bar, set Microphone to Allow, reload, and try again. Or type the command.', 'माइक्रोफ़ोन बंद है। एड्रेस बार में ताले के निशान से माइक्रोफ़ोन “Allow” कीजिए, पेज रीलोड करके फिर बोलिए।')); return; }
      if (err === 'audio-capture') { endSession(); say(L('No microphone was found. Connect one, or type the command.', 'कोई माइक्रोफ़ोन नहीं मिला। माइक लगाइए या कमांड टाइप कीजिए।')); return; }
      // silence, a hiccup of the speech service, anything else: keep listening, quietly, until the session is over
      if (!session.stopped && !panel.hidden && Date.now() - session.start < (session.auto ? 8000 : SESSION_MS)) { setTimeout(() => listenBrowser(true), 150); return; }
      const auto = session.auto, peak = endSession();
      if (panel.hidden || auto) return;
      line('bot', peak < 6
        ? L('I could not hear any sound from the microphone: check it is not muted. Tap the mic to try again.', 'माइक्रोफ़ोन से कोई आवाज़ नहीं आई: देखिए कि म्यूट तो नहीं है। फिर से माइक दबाइए।')
        : L('Tap the mic to speak again.', 'फिर बोलने के लिए माइक दबाइए।'));
    };
    try { rec.start(); } catch (e) { /* already started */ }
  }
  // ------------------------------------------------------------------ offline speech: Whisper on this computer
  // The model (models/, vendor/) is downloaded once with `python tools/get_speech_model.py`. Without it the
  // browser's own online speech service is used instead (listenBrowser above).
  // Whisper small hears Indian accents and road names better than base (about 8-12 s a command instead of 3);
  // base is the fallback when small is not downloaded.
  let haveModel = false, whisper = null, recSession = null, whisperModel = 'onnx-community/whisper-small';
  const hasModel = m => fetch(`models/${m}/config.json`, { method: 'HEAD' }).then(r => r.ok).catch(() => false);
  hasModel(whisperModel).then(ok => ok || hasModel(whisperModel = 'onnx-community/whisper-base')).then(ok => { haveModel = ok; });
  const statusEl = () => panel.querySelector('.assist-status');
  function status(text) { const el = statusEl(); if (!el) return; el.hidden = !text; el.textContent = text || ''; }
  function whisperInit() {
    if (whisper) return whisper;
    whisper = { ready: false, failed: false, jobs: new Map(), id: 0, worker: null };
    try {
      const w = new Worker('js/whisper-worker.js', { type: 'module' });
      whisper.worker = w;
      w.onmessage = e => {
        const m = e.data;
        if (m.type === 'progress' && !whisper.ready) status(L(`Loading the voice model… ${Math.round(m.progress || 0)}%`, `वॉइस मॉडल लोड हो रहा है… ${Math.round(m.progress || 0)}%`));
        else if (m.type === 'ready') { whisper.ready = true; status(''); }
        else if (m.type === 'error') { whisper.failed = true; status(''); console.warn('Whisper:', m.message); }
        else if (m.type === 'text') { const j = whisper.jobs.get(m.id); whisper.jobs.delete(m.id); if (j) j(m); }
      };
      w.onerror = err => { whisper.failed = true; status(''); console.warn('Whisper worker:', err.message); for (const j of whisper.jobs.values()) j({ text: '' }); whisper.jobs.clear(); };
      w.postMessage({ type: 'load', model: whisperModel });
      status(L('Loading the voice model…', 'वॉइस मॉडल लोड हो रहा है…'));
    } catch (err) { whisper.failed = true; }
    return whisper;
  }
  const transcribe = audio => new Promise(res => {
    const id = ++whisper.id; whisper.jobs.set(id, res);
    whisper.worker.postMessage({ type: 'transcribe', id, audio, language: lang === 'hi-IN' ? 'hindi' : 'english' }, [audio.buffer]);
  });
  // what Whisper sometimes "hears" in silence or noise
  const NOISE = /^(\[.*\]|\(.*\)|thank you\.?|thanks for watching\.?|you\.?|bye\.?|okay\.?|\.+|धन्यवाद।?)$/i;
  const heardLog = []; // the words as heard, before names were corrected (for learning from "no, I meant …")
  function heardText(t) {
    const raw = t;
    t = fixNames(applyLearned(t)); // "Tulsi Mark" → "Tulsi Marg": show the names it understood
    heardLog.push({ raw, fixed: t }); if (heardLog.length > 6) heardLog.shift();
    if (!live) live = line('me', t);
    live.classList.remove('interim'); live.textContent = t;
    const ns = namesIn(t).filter(n => !t.includes(n.name));
    if (ns.length) { const h = document.createElement('span'); h.className = 'al-heard'; h.textContent = `≈ ${ns.map(n => n.name).join(' · ')}`; live.appendChild(h); }
    live = null;
    handle(t, true);
  }
  // Deepgram (controller, online, when the server has its key): the recording as a WAV, with the area's road and
  // place names as key terms so it spells them right. null when it cannot be reached (then the offline model).
  function wavOf(f32, rate) {
    const b = new ArrayBuffer(44 + f32.length * 2), v = new DataView(b);
    const str = (o, x) => { for (let i = 0; i < x.length; i++) v.setUint8(o + i, x.charCodeAt(i)); };
    str(0, 'RIFF'); v.setUint32(4, 36 + f32.length * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true);
    v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, f32.length * 2, true);
    for (let i = 0; i < f32.length; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, f32[i])) * 0x7fff, true);
    return b;
  }
  async function deepgram(audio, rate) {
    try {
      const M = mapNames(), kt = [...new Set([...M.roads, ...M.places].map(x => x.name).filter(n => n && n.length > 3))].slice(0, 60);
      const q = new URLSearchParams({ lang });
      kt.forEach(k => q.append('kt', k));
      const r = await fetch(`api/stt?${q}`, { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: wavOf(audio, rate) });
      if (!r.ok) { console.warn('Deepgram: HTTP', r.status); return null; }
      const j = await r.json();
      return { text: j.text || '' };
    } catch (err) { console.warn('Deepgram:', err.message); return null; }
  }
  async function listenWhisper(o = {}) {
    if (recSession) { recSession.finish(); return; } // a second press: stop and use what was said so far
    stopVoice(); // never listen over its own voice
    if (!cloudSTT()) whisperInit();
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }); }
    catch (e) { say(L('The microphone is blocked or missing. Click the lock icon in the address bar, set Microphone to Allow, reload, and try again. Or type the command.', 'माइक्रोफ़ोन बंद है या नहीं मिला। एड्रेस बार में ताले के निशान से माइक्रोफ़ोन “Allow” कीजिए, पेज रीलोड करके फिर बोलिए।')); return; }
    const ac = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 16000 });
    const src = ac.createMediaStreamSource(stream), proc = ac.createScriptProcessor(4096, 1, 1), mute = ac.createGain();
    mute.gain.value = 0;
    const lvl = panel.querySelector('.assist-level'), bar = lvl.querySelector('i');
    lvl.hidden = false;
    const track = stream.getAudioTracks()[0]; panel.querySelector('.assist-micname').textContent = `Microphone: ${track && track.label ? track.label : 'default'}${cloudSTT() ? ' · speech to text: Deepgram' : ''}`;
    micBtn.classList.add('on');
    live = line('me', L('…listening, speak now', '…सुन रहा हूँ, बोलिए'), 'interim');
    const chunks = [], pre = [], t0 = performance.now(), rate = ac.sampleRate;
    let started = false, lastVoice = 0, floor = 0.003, peak = 0, startAt = 0, total = 0, voiceLen = 0, voiced = 0;
    const s = recSession = { done: false, busy: false, upTo: 0, text: '', auto: !!o.auto };
    const joined = () => { const a = new Float32Array(total); let o = 0; for (const c of chunks) { a.set(c, o); o += c.length; } return a; };
    // the words so far, while you are still speaking (Whisper on what was said up to now, about every second)
    // live words while you speak: the browser's own recogniser, for display only (Whisper makes the final text)
    function liveWords() {
      if (!SR || s.done || s.srFailed) return;
      let r2;
      try { r2 = new SR(); } catch (e) { s.srFailed = true; return; }
      s.sr = r2; r2.lang = lang; r2.interimResults = true; r2.continuous = false; r2.maxAlternatives = 1;
      r2.onresult = e => {
        const t = [...e.results].map(x => x[0].transcript).join(' ').replace(/\s+/g, ' ').trim();
        if (t) { s.srWorks = true; if (!s.done && live && live.classList.contains('interim')) live.textContent = `${t} …`; }
      };
      r2.onerror = e => { if (e.error !== 'no-speech' && e.error !== 'aborted') s.srFailed = true; };
      r2.onend = () => { if (!s.done && !s.srFailed) setTimeout(liveWords, 100); }; // keep it going until you stop
      try { r2.start(); } catch (e) { s.srFailed = true; }
    }
    // live words from Vosk: finished phrases + the phrase being said now
    const vm = vosk.models[lang === 'hi-IN' ? 'hi' : 'en'];
    const showLive = () => { const t = [...(s.vDone || []), s.vNow || ''].join(' ').replace(/\s+/g, ' ').trim(); if (t && !s.done && live && live.classList.contains('interim')) live.textContent = `${t} …`; };
    if (vm) vm.then(model => {
      if (!model || s.done) { if (!model) liveWords(); return; }
      try {
        const kr = new model.KaldiRecognizer(rate);
        kr.on('partialresult', m => { s.vNow = m.result.partial; showLive(); });
        kr.on('result', m => { if (m.result.text) { (s.vDone = s.vDone || []).push(m.result.text); s.vNow = ''; showLive(); } });
        s.vrec = kr;
        for (const c of chunks) kr.acceptWaveformFloat(c, rate); // what was said before it was ready
      } catch (err) { console.warn('Vosk:', err); liveWords(); }
    }); else liveWords();
    function partial() {
      if (!whisper) return; // Deepgram makes the text: no offline passes while speaking
      if (s.vrec || (vm && performance.now() - t0 < 2500)) return; // Vosk is typing the words
      if (SR && !s.srFailed && (s.srWorks || performance.now() - t0 < 2500)) return; // the browser is showing the words: keep the CPU for the final pass
      if (s.busy || s.done || !whisper.ready || total - s.upTo < rate * 0.9) return;
      if (performance.now() - lastVoice > 250) return; // gone quiet: the end is near, leave the CPU free for the final pass
      s.busy = true;
      const upTo = total, upToVoice = voiceLen;
      transcribe(joined()).then(m => {
        s.busy = false;
        const t = String(m.text || '').replace(/\s+/g, ' ').trim();
        if (!t || NOISE.test(t)) return;
        s.upTo = upTo; s.text = t; s.voiceUpTo = upToVoice;
        if (!s.done && live && live.classList.contains('interim')) live.textContent = `${t} …`;
        if (s.done && s.onPartial) s.onPartial();
      });
    }
    proc.onaudioprocess = ev => {
      if (s.done) return;
      const d = ev.inputBuffer.getChannelData(0);
      let sum = 0; for (let i = 0; i < d.length; i++) sum += d[i] * d[i];
      const rms = Math.sqrt(sum / d.length), now = performance.now();
      peak = Math.max(peak, rms);
      bar.style.width = `${Math.min(100, rms * 1200)}%`;
      if (!started) { floor = floor * 0.9 + Math.min(rms, 0.05) * 0.1; pre.push(new Float32Array(d)); if (pre.length > 4) pre.shift(); }
      const voice = rms > Math.max(0.01, floor * 3);
      if (voice && !started) { started = true; startAt = now; for (const p of pre) { chunks.push(p); total += p.length; } }
      if (started) { const c = new Float32Array(d); chunks.push(c); total += d.length; if (s.vrec) try { s.vrec.acceptWaveformFloat(c, rate); } catch (e) { /* skip */ } }
      if (voice) { lastVoice = now; voiceLen = total; if (started) voiced++; }
      if (started) partial();
      if (started && now - lastVoice > 1500) {                       // quiet for 1.5 s: the end of what was said ...
        if (voiced >= 2) s.finish();
        else { started = false; voiced = 0; chunks.length = 0; total = 0; voiceLen = 0; if (live) live.textContent = L('…listening, speak now', '…सुन रहा हूँ, बोलिए'); } // ... or just a click / a noise: keep waiting
      }
      else if (started && now - startAt > 15000) s.finish();         // at most 15 s at a time
      else if (!started && now - t0 > (s.auto ? 8000 : 20000)) s.finish(); // nothing said: 20 s (8 s when it opened by itself)
    };
    src.connect(proc); proc.connect(mute); mute.connect(ac.destination);
    s.finish = async () => {
      if (s.done) return;
      s.done = true; recSession = null;
      if (s.sr) try { s.sr.abort(); } catch (e) { /* stopped */ }
      if (s.vrec) try { s.vrec.remove(); } catch (e) { /* gone */ }
      try { proc.disconnect(); src.disconnect(); } catch (e) { /* gone */ }
      stream.getTracks().forEach(t => t.stop()); try { ac.close(); } catch (e) { /* closed */ }
      micBtn.classList.remove('on'); lvl.hidden = true;
      if (!started || panel.hidden) {
        if (live) live.remove(); live = null;
        if (!panel.hidden && !s.auto) line('bot', peak < 0.003 ? L('I could not hear any sound from the microphone: check it is not muted. Tap the mic to try again.', 'माइक्रोफ़ोन से कोई आवाज़ नहीं आई: देखिए कि म्यूट तो नहीं है। फिर से माइक दबाइए।') : L('Tap the mic to speak again.', 'फिर बोलने के लिए माइक दबाइए।'));
        return;
      }
      // the last live result already covers everything you said: use it, no need to wait for another pass
      const covered = () => s.text && s.voiceUpTo >= voiceLen;
      if (s.busy) await new Promise(r => { s.onPartial = r; setTimeout(r, 8000); }); // a live pass is running: its result may be all we need
      let m;
      if (covered()) m = { text: s.text };
      else {
        const typed = [...(s.vDone || []), s.vNow || ''].join(' ').replace(/\s+/g, ' ').trim(); // the live words stay until the final text replaces them
        if (live) live.textContent = typed ? `${typed} …` : s.text ? `${s.text} …` : cloudSTT() || (whisper && whisper.ready) ? L('…understanding', '…समझ रहा हूँ') : L('…loading the voice model, then understanding', '…वॉइस मॉडल लोड हो रहा है, फिर समझूँगा');
        if (cloudSTT()) m = await deepgram(joined(), rate); // Deepgram; the offline model if it cannot be reached
        if (!m) { whisperInit(); m = whisper.failed ? { text: '' } : await transcribe(joined()); }
      }
      const t = String(m.text || '').replace(/\s+/g, ' ').trim();
      if (whisper && whisper.failed && SR) { if (live) live.remove(); live = null; status(''); listenBrowser(); return; } // the model could not run here: the browser's speech instead
      if (!t || NOISE.test(t)) { if (live) live.remove(); live = null; if (!s.auto) line('bot', L('I could not make out the words. Tap the mic and say it again.', 'शब्द समझ नहीं आए। माइक दबाकर फिर बोलिए।')); return; }
      heardText(t);
      void rate;
    };
  }
  // ------------------------------------------------------------------ live typing: Vosk (streaming, offline)
  // A small streaming model (Indian English and Hindi) that gives the words as you say them, for the bubble while
  // you speak. Whisper still makes the final text the assistant acts on. Files: vendor/vosk/vosk.js, models/vosk/*.tar.gz.
  const vosk = { lib: null, models: {} };
  let haveVosk = false;
  fetch('models/vosk/en.tar.gz', { method: 'HEAD' }).then(r => { haveVosk = r.ok; }).catch(() => {});
  function voskLib() {
    if (vosk.lib) return vosk.lib;
    vosk.lib = window.Vosk ? Promise.resolve(window.Vosk) : new Promise((ok, no) => {
      const sc = document.createElement('script'); sc.src = 'vendor/vosk/vosk.js';
      sc.onload = () => ok(window.Vosk); sc.onerror = no; document.head.appendChild(sc);
    });
    return vosk.lib;
  }
  function voskModel(l) {
    const key = l === 'hi-IN' ? 'hi' : 'en';
    if (!haveVosk) return Promise.resolve(null);
    if (!vosk.models[key]) vosk.models[key] = voskLib().then(V => V.createModel(`models/vosk/${key}.tar.gz`, -1)).catch(err => { console.warn('Vosk:', err); return null; });
    return vosk.models[key];
  }
  // the mic: the offline model when it is on this computer, the browser's speech service otherwise
  function listen(o = {}) {
    if ((cloudSTT() || (haveModel && !(whisper && whisper.failed))) && window.isSecureContext) return listenWhisper(o);
    return listenBrowser(false, o);
  }
  function open(show = true) {
    panel.hidden = !show;
    if (show && !log.children.length) {
      const recent = mem.chat.filter(c => Date.now() - c.t < 12 * 3600e3).slice(-12); // today's conversation, remembered
      for (const c of recent) line(c.who, c.text, 'old');
      if (recent.length) line('bot', L('Earlier today. I remember what we talked about.', 'आज की पिछली बातचीत। मुझे याद है।'), 'sep');
      line('bot', app.hello); // written, not spoken, so the mic can listen straight away
    }
    if (show && haveModel && !cloudSTT()) whisperInit(); // start loading the models as soon as the panel opens
    if (show && haveBrain) brainInit();
    if (show) voskModel(lang);
  }
  micBtn.addEventListener('click', () => listen());
  panel.querySelector('[data-close]').addEventListener('click', () => { if (recSession) { open(false); recSession.finish(); } if (session) { session.stopped = true; try { rec.stop(); } catch (e) { /* stopped */ } endSession(); } open(false); });
  panel.querySelectorAll('.assist-lang button').forEach(b => b.addEventListener('click', () => setLang(b.dataset.l)));
  input.addEventListener('keydown', e => { if (e.key === 'Enter' && input.value.trim()) { handle(input.value.trim()); input.value = ''; } });
  panel.querySelector('.assist-ex').addEventListener('click', e => { const b = e.target.closest('button'); if (b) handle(b.textContent); });

  // Hindi in, Hindi out: a command said or typed in Hindi (or with the हिंदी button on) gets its reply in Hindi
  let HI = false, lastSpoken = false;
  const L = (en, hi) => (HI && hi ? hi : en);
  function handle(said, spoken) {
    if (!spoken) line('me', said);
    HI = /[ऀ-ॿ]/.test(said) || lang === 'hi-IN';
    lastSpoken = !!spoken;
    remember('me', said);
    said = applyLearned(said);
    const t = norm(said);
    if (!t) return;
    if (pending) {
      const p = pending; pending = null;
      if (p.choose) { // which of these did you mean?
        const it = best(t, p.choose, x => x.name, 0.3);
        if (it) { reply(p.then(it)); return; }
        if (NO.test(t)) { say(L('OK, cancelled. Nothing was changed.', 'ठीक है, रद्द कर दिया। कुछ नहीं बदला।')); return; }
      } else {
        // a change to what was asked ("make it 2 hours", "nahi, aadha ghanta", "because of a protest"): the same
        // request with the new details, asked once more
        const fix = p.said && correctionOf(t, p.said);
        if (fix) { route(norm(fix), fix); return; } // "no, I meant Tulsi Marg": the same request on that road
        const ch = p.said && changeOf(t);
        if (ch) { const merged = mergeChange(p.said, ch); route(norm(merged), merged); return; }
        if (YES.test(t)) { try { p.run(); if (p.said) { mem.done.push({ t: Date.now(), text: p.said, area: areaNow() }); saveMem(); } } catch (err) { console.error(err); say(L('That did not work. Please do it on the screen.', 'यह नहीं हो पाया। कृपया स्क्रीन पर करें।')); } return; }
        if (NO.test(t)) { say(L('OK, cancelled. Nothing was changed.', 'ठीक है, रद्द कर दिया। कुछ नहीं बदला।')); return; }
      } // otherwise: a new command instead
    }
    if (/^(help|what can i say|commands|madad|kya bol sakte|kya kar sakte)/.test(t)) { say(L(`You can say, for example: ${app.examples.slice(0, 4).map(x => `“${x}”`).join(', ')}.`, `आप ऐसे बोल सकते हैं: ${app.examples.slice(0, 4).map(x => `“${x}”`).join(', ')}।`)); return; }
    if (/satellite|sateli/.test(t)) { mapType('hybrid'); say(L('Satellite view.', 'सैटेलाइट व्यू।')); return; }
    if (/(street|normal|road) map|map view|show map/.test(t)) { mapType('roadmap'); say(L('Street map.', 'स्ट्रीट मैप।')); return; }
    if (/^(open )?history|records/.test(t)) { const a = $('.apphead a[href^="history.html"]'); if (a) { a.click(); say(L('History opened in a new tab.', 'हिस्ट्री नए टैब में खुल गई।')); return; } }
    if (memoryTalk(t)) return;
    route(t, said);
  }
  // What was meant: the brain (meaning of the sentence, any phrasing, English / Hindi / Hinglish) picks the action;
  // the action then reads the road, place, time and reason from the sentence. Questions and anything that is not an
  // action are answered from the live situation.
  async function route(t, said) {
    said = withMemory(said); t = norm(said);
    lastSaid = said;
    noteRoad(said);
    const oops = err => { console.error(err); return L('Something went wrong with that command. Please try it on the screen.', 'इस कमांड में गड़बड़ हुई। कृपया स्क्रीन पर करें।'); };
    const tryAction = async text => { // an action may take a moment (finding the road, the route in live traffic)
      try { const r = app.handle(norm(text), text); return r && typeof r.then === 'function' ? await r.catch(oops) : r; } catch (err) { return oops(err); }
    };
    // a clear command word at the start ("show …", "close …", "take me to …") is that command: no guessing
    if (STRONG.test(t)) { const r0 = await tryAction(said); if (r0) { reply(r0); return; } }
    let u = null;
    if (haveBrain) { brainInit(); try { u = await understand(said); } catch (err) { console.warn('brain:', err); } }
    const sure = u && u.score >= BRAIN_SURE && u.score - u.second >= 0.01;
    const ans = u && sure && app.answer && app.answer[u.intent];
    if (ans && !tryWords(t)) { reply(ans(said)); return; } // a question: answered from the live situation
    let r = null;
    if (sure && !ans) {
      const it = app.intents.find(i => i.name === u.intent);
      if (it.prefix) r = await tryAction(t === norm(`${it.prefix} ${said}`) ? said : `${it.prefix} ${said}`);
    }
    if (!r) r = await tryAction(said);
    if (!r && u && app.answer && app.answer[u.intent] && u.score >= BRAIN_SURE - 0.03) { reply(app.answer[u.intent](said)); return; } // a likely question
    if (!r) { const q = (app.questions || []).concat(Q_COMMON).find(([re]) => re.test(t)); if (q && app.answer[q[1]]) { reply(app.answer[q[1]](said)); return; } } // a question in plain words
    reply(r);
  }
  const STRONG = /^(show|zoom|where is|close|block|shut|barricade|re ?open|extend|send|publish|draft|crash|ambulance|report|take me|navigate|drive me|start|end|accept|approve|decline|dismiss|hold|request|ask for)/;
  // A reply to "…? Say yes or no" that changes a detail instead: a new time and / or reason, no new action
  let lastSaid = '';
  const TIME_RE = /\b(for\s+)?(\d+(\.\d+)?|one|ek|two|do|three|teen|tin|four|chaar|char|five|paanch|panch|ten|das|fifteen|pandrah|twenty|bees|thirty|tees|forty|fourty|sixty|saath|ninety|nabbe|an|a|half an?|aadha|adha|aadhe|dedh|derh|dhai|dhaai)\s*(hours?|hrs?|ghante|ghanta|ghanton|minutes?|mins?|min|minat)\b(\s*(ke|ki)\s*liye)?/g;
  function changeOf(t) {
    if (tryWords(t)) return null;
    const min = minutesIn(t), reason = (REASONS.find(([, re]) => re.test(t)) || [])[0];
    return min || reason ? { min, reason } : null;
  }
  function mergeChange(orig, { min, reason }) {
    let o = norm(orig);
    if (min) o = `${o.replace(TIME_RE, ' ')} for ${min} minutes`;
    if (reason) {
      o = o.replace(/\b(because of|because|due to|kyunki|ki wajah se|ke karan)\b/g, ' ');
      for (const [, re] of REASONS) o = o.replace(new RegExp(`\\b\\w*(?:${re.source})\\w*\\b`, 'g'), ' ');
      o = `${o} because of ${reason.toLowerCase()}`;
    }
    return o.replace(/\s+/g, ' ').trim();
  }
  // ---- memory helpers
  const allNames = () => { const M = mapNames(); return [...M.roads, ...M.places]; };
  // the words in a sentence that name a map name ("maharaj agrasen marg" in "close maharaj agrasen marg for an hour")
  function spanOf(text, name) {
    const ws = text.split(/\s+/), need = score(text, name).hit || 0, nt = tokens(name);
    if (!need) return null;
    for (let len = 1; len <= ws.length; len++)
      for (let i = 0; i + len <= ws.length; i++) if ((score(ws.slice(i, i + len).join(' '), name).hit || 0) >= need) {
        let a = i, b = i + len;
        while (b < ws.length && nt.includes(ALIAS(norm(ws[b])))) b++; // its "Marg", "Road"
        while (a > 0 && nt.includes(ALIAS(norm(ws[a - 1])))) a--;
        return [a, b];
      }
    return null;
  }
  // a name taught, for this area: the next time those words are heard they mean that name
  function learn(phrase, name) {
    const a = areaNow(), k = norm(phrase);
    if (!k || norm(name) === k) return;
    (mem.learned[a] = mem.learned[a] || {})[k] = name; saveMem(); mapCache = null;
  }
  function applyLearned(text) {
    const taught = Object.entries(mem.learned[areaNow()] || {}).sort((a, b) => b[0].length - a[0].length);
    for (const [ph, nm] of taught) {
      const n = norm(text);
      if (n.includes(norm(nm)) || allNames().some(x => x.name !== nm && norm(x.name).includes(ph) && n.includes(norm(x.name)))) continue; // that name, or a longer one with these words, said in full
      const re = new RegExp(`(^|[^\\w])${ph.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '[\\s,.-]+')}(?=$|[^\\w])`, 'i');
      text = text.replace(re, (m, pre) => pre + nm);
    }
    return text;
  }
  // "no, I meant Tulsi Marg" / "nahi, Dadri Road" / "not that one, Sector 18": the request again with that name in
  // place of the one understood. If the first name was misheard, those sounds are learnt as the right name.
  function correctionOf(t, orig) {
    if (!/^(no|nope|nahi|nahin|na|not|galat|wrong|i meant|i mean|mera matlab|matlab|actually|instead)\b/.test(t)) return null;
    let rest = t.replace(/^(no|nope|nahi|nahin|na|galat|wrong|actually)\b\s*/, '').replace(/^(not that( one| road)?|i meant|i mean|mera matlab( tha| hai)?|matlab|instead)\b\s*/, '').replace(/\s+(tha|hai|thi|instead)$/, '').trim();
    if (/\bnot\b.*\bbut\b/.test(rest)) rest = rest.replace(/^.*\bbut\b\s*/, '');
    if (!rest) return null;
    const all = allNames(), inOrig = x => [x.name, ...(x.alt || [])].some(n => score(orig, n).s >= 0.99);
    const now = best(rest, all.filter(x => !inOrig(x)), x => x.name, 0.6);
    if (!now) return null;
    const old = best(orig, all.filter(x => x !== now), x => x.name, 0.34);
    if (!old) return null;
    const span = spanOf(orig, old.name);
    if (!span) return null;
    const h = heardLog.slice().reverse().find(x => norm(x.fixed) === norm(orig)), raw = h ? h.raw : orig; // the words as heard (or typed)
    const rs = spanOf(raw, old.name), heard = rs ? raw.split(/\s+/).slice(rs[0], rs[1]).join(' ') : null;
    if (heard && norm(heard) !== norm(old.name) && heard.split(/\s+/).length <= 5) learn(heard, now.name);
    const ws = orig.split(/\s+/); ws.splice(span[0], span[1] - span[0], now.name);
    return ws.join(' ');
  }
  // "close it", "show that road", "usko kholo": the road talked about last
  const REF = /\b(it|that road|this road|the same road|same road|that one|there|wahi sadak|wahi road|wahan|vahan|usko|use|isko|ise|us sadak|us road|wo sadak|woh sadak|vo sadak)\b/;
  const ROAD_VERB = /(close|band|block|shut|show|dikhao|zoom|crash|accident|re ?open|^open|khol|extend|badha|clear|green|report|take me|go to|le chalo|how long|kab tak|kab khul|when)/;
  function withMemory(said) {
    const t = norm(said), r = mem.road;
    if (!r || r.area !== areaNow() || !REF.test(t) || !ROAD_VERB.test(t)) return said;
    if (namesIn(t).some(n => n.s >= 0.6)) return said; // a name was said
    return t.replace(REF, r.text);
  }
  function noteRoad(said) {
    const ns = namesIn(norm(said)).filter(n => n.s >= 0.6);
    if (ns.length) { mem.road = { text: ns[0].name, area: areaNow() }; saveMem(); }
  }
  // teaching a name, asking what was done, "same for …", forgetting
  function memoryTalk(t) {
    const all = allNames();
    const m = t.match(/^(?:please )?(?:remember (?:that )?)?(?:when i say|if i say|jab (?:main|mai|me) (?:bolu|bolun|kahu|kahun|bolta hoon)|agar (?:main|mai) (?:bolu|bolun))\s+(.+?)\s+(?:i mean|it means|that means|mera matlab|to matlab|matlab)\s+(?:hai\s+)?(.+?)(?:\s+(?:hai|se hai))?$/)
      || t.match(/^(?:remember (?:that )?)?(.+?)\s+(?:means|ka matlab hai|ka matlab|is the same as|is also called)\s+(.+?)(?:\s+hai)?$/);
    if (m && all.length && m[1].split(' ').length <= 6) {
      const it = best(m[2], all, x => x.name, 0.5);
      if (!it) { say(L(`I could not find “${m[2]}” on this map.`, `“${m[2]}” इस मैप पर नहीं मिला।`)); return true; }
      learn(m[1], it.name);
      say(L(`Got it: when you say “${m[1]}”, I will take it as ${it.name}.`, `ठीक है: जब आप “${m[1]}” बोलेंगे, मैं उसे ${it.name} समझूँगा।`));
      return true;
    }
    if (/^(forget everything|forget all|clear (your |the )?memory|reset (your )?memory|sab bhool jao|memory clear)/.test(t)) {
      Object.assign(mem, blankMem()); saveMem(); mapCache = null;
      say(L('Done: I have forgotten our conversation and the names you taught me.', 'हो गया: बातचीत और सिखाए नाम भूल गया।')); return true;
    }
    if (/^(what (did|have) i (ask|asked|say|said|do|done|close|closed)|what (have|did) (we|you) do(ne)?|what do you remember|my last (command|request)|maine kya (kaha|bola|kiya)|humne kya kiya|kya yaad hai|tumhe kya yaad hai)/.test(t)) {
      const done = mem.done.filter(d => d.area === areaNow()).slice(-5), taught = Object.entries(mem.learned[areaNow()] || {});
      const asked = mem.chat.filter(c => c.who === 'me').slice(-6, -1).map(c => c.text);
      const parts = [];
      parts.push(done.length ? L(`Done today: ${done.map(d => `${hhmm(d.t)} “${d.text}”`).join('; ')}.`, `आज किया: ${done.map(d => `${hhmm(d.t)} “${d.text}”`).join('; ')}।`)
        : asked.length ? L(`You last asked: ${asked.map(x => `“${x}”`).join(', ')}.`, `आपने पूछा था: ${asked.map(x => `“${x}”`).join(', ')}।`) : L('We have not done anything yet.', 'अभी कुछ नहीं किया।'));
      if (mem.road && mem.road.area === areaNow()) parts.push(L(`The road we last talked about: ${mem.road.text}.`, `पिछली बार की सड़क: ${mem.road.text}।`));
      const evs = (mem.events || []).filter(e => e.area === areaNow()).slice(-3).reverse();
      if (evs.length) parts.push(L(`Last events: ${evs.map(e => `${e.at} ${e.type === 'closure' ? `${e.where} closed` : `${e.title.toLowerCase()} on ${e.where}`}${e.ended === 'gone' ? ' (no longer in force)' : e.ended ? ` (${e.type === 'closure' ? 'reopened' : 'cleared'} ${e.ended})` : e.until ? ` (until ${e.until})` : ''}`).join('; ')}.`, `पिछली घटनाएँ: ${evs.map(e => `${e.at} ${e.where}`).join('; ')}।`));
      if (taught.length) parts.push(L(`Names you taught me: ${taught.map(([a, b]) => `“${a}” = ${b}`).join(', ')}.`, `आपके सिखाए नाम: ${taught.map(([a, b]) => `“${a}” = ${b}`).join(', ')}।`));
      say(parts.join(' ')); return true;
    }
    // "do the same for Dadri Road", "same on Sector 18", "wahi Tulsi Marg ke liye"
    if (/^(do (the )?same|same( thing)?|wahi|vahi|yahi)\b/.test(t)) {
      const last = [...mem.done].reverse().find(d => d.area === areaNow()), now = best(t, all, x => x.name, 0.6);
      for (const base of [lastSaid, last && last.text]) { // the last request, else the last thing done
        if (!base || !now) continue;
        const old = best(base, all.filter(x => x !== now), x => x.name, 0.34), span = old && spanOf(base, old.name);
        if (span) { const ws = base.split(/\s+/); ws.splice(span[0], span[1] - span[0], now.name); const cmd = ws.join(' '); route(norm(cmd), cmd); return true; }
      }
    }
    return false;
  }
  // a clear action word in the sentence itself: the action, not a chat
  const tryWords =t => /^(close|band|block|shut|send|bhej|draft|crash|ambulance|report|take me|start|end trip|accept|turn)\b/.test(t);
  // a reply; a question (yes / no, or which one) waits for the answer: said after a tap on the mic, or typed
  function reply(r) {
    if (!r) r = L(`Sorry, I did not get that. Try: “${app.examples[0]}”.`, `माफ़ कीजिए, समझ नहीं आया। ऐसे बोलिए: “${app.examples[0]}”।`);
    if (typeof r === 'string') { say(r); return; }
    const done = say(r.say);
    if (r.confirm) pending = { run: r.confirm, said: lastSaid };
    if (r.choose) pending = { choose: r.choose, then: r.then };
    void done; // the mic opens only when tapped (or Ctrl + M): the answer is said after a tap, or typed
  }
  const ask = (en, hi, run) => ({ say: L(`${en} Tap the mic and say “yes” or “no”.`, `${hi} माइक दबाकर “हाँ” या “नहीं” बोलिए।`), confirm: run });
  const after = (ms, fn) => setTimeout(fn, ms);

  // ------------------------------------------------------------------ SAARTHI Live: the page, and this area's roads and places
  // The roads and places come from OpenStreetMap (the area's road network and its places list, the same files the
  // simulator uses); a stretch of road said by name is turned into two points on the map, and Google finds the road
  // between them, exactly as two clicks would. A place the list does not have is looked up with Google Places.
  const LV = () => window.SAARTHI_LIVE;
  const G = window.SAARTHI_GMAPS;
  const loadJS = src => new Promise(ok => { const s = document.createElement('script'); s.src = src; s.onload = s.onerror = () => { mapCache = null; brain.exReady = null; ok(); }; document.head.appendChild(s); });
  if (!(window.SAARTHI_NETWORKS || {})[me.area]) loadJS(`js/sim/networks/${me.area}.js`);
  if (!(window.SAARTHI_PLACES || {})[me.area]) loadJS(`js/places/${me.area}-places.js`);
  const NET = () => (window.SAARTHI_NETWORKS || {})[me.area];
  function toLL(x, y) { const N = NET(), lat0 = N.center[0], lon0 = N.center[1]; return { lat: lat0 - (y - N.size.h / 2) / 110540, lng: lon0 + (x - N.size.w / 2) / (Math.cos(lat0 * Math.PI / 180) * 111320) }; }
  const fmtMins = m => (m % 60 === 0 && m >= 60 ? `${m / 60} hour${m === 60 ? '' : 's'}` : m > 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} minutes`);
  const clockIn = m => new Date(Date.now() + m * 60e3).toTimeString().slice(0, 5);
  // the reasons of the Close a road form, from what was said
  const LREASON = [['waterlogging', /water|paani|pani|flood|jal|baarish|barish|rain/], ['protest', /protest|dharna|andolan|strike|hadtal|hartal|procession|juloos|julus|rally|yatra/], ['works', /road ?works?|repair|construction|digging|marammat|khudai/],
    ['vip', /vip|minister|convoy|mantri/], ['tree', /tree|ped gir|ped gira/], ['event', /event|concert|match|mela|function/], ['crash', /crash|accident|takkar|collid/]];
  const LRHI = { waterlogging: 'जलभराव', protest: 'धरना / रैली', works: 'सड़क का काम', vip: 'वीआईपी मूवमेंट', tree: 'पेड़ गिरा', event: 'कार्यक्रम', crash: 'दुर्घटना', other: 'अन्य' };
  const reasonKey = t => (LREASON.find(([, re]) => re.test(t)) || [])[0] || null;
  // where "near / at / ke paas" is in what was said (the name after it is only the landmark)
  const nearAt = t => t.split(' ').findIndex(w => /^(near|at|by|towards|paas|pass|nikat|kareeb|karib|saamne|samne|outside|bahar)$/.test(w));

  const GENERIC_ROAD = /^(motorway|trunk|primary|secondary|tertiary|unclassified|residential)( link)? road|→/i;
  const plainRoad = n => n.replace(/ \((N|S|E|W|NE|NW|SE|SW)\)$/, '').replace(/ (Underpass|Flyover Loop)$/, m => m);
  // what people call things here, if the map has the thing (short forms, the mall inside a cinema's name…)
  const SAY_ROAD = { 'Dadri Road': ['Dodgery Road', 'Dadari Road', 'Dodri Road', 'Dadry Road'], 'Dadri Main Road': ['Dodgery Main Road', 'Dadari Main Road'], 'DND Flyway': ['DND', 'DND flyover', 'Delhi Noida Direct'], 'Noida-Greater Noida Expressway': ['expressway', 'Greater Noida expressway', 'Noida expressway'], 'Noida Film City Flyover': ['Film City flyover', 'Film City'], 'Rajnigandha Underpass': ['Rajnigandha chowk', 'Rajnigandha'], 'Delhi - Meerut Expressway': ['Meerut expressway', 'DME'], 'National Highway 24 Bypass Flyover': ['NH 24', 'NH24', 'national highway 24'], 'National Highway 9 Bypass': ['NH 9 bypass'], 'Mahamaya Flyover': ['Mahamaya'], 'Inner Circle': ['CP inner circle', 'inner circle'], 'Outer Circle': ['CP outer circle'] };
  const SAY_PLACE = { 'PVR Mall of India': ['DLF Mall', 'DLF Mall of India', 'Mall of India'], 'BIG Cinemas TGIP': ['GIP Mall', 'Great India Place', 'GIP'], 'Noida Sector 18': ['Sector 18 metro'], 'Rajiv Chowk': ['Rajiv Chowk metro', 'CP metro'] };
  let mapCache = null;
  function mapNames() {
    const N = NET();
    if (!N) return { roads: [], places: [], names: [] };
    if (mapCache && mapCache.N === N && mapCache.P === (window.SAARTHI_PLACES || {})[me.area]) return mapCache;
    const P = (window.SAARTHI_PLACES || {})[me.area] || { places: [], hi: {} };
    const roads = new Map();
    for (const Lk of N.links) if (Lk.name && !GENERIC_ROAD.test(Lk.name) && (!Lk.kind || Lk.kind === 'road') && (Lk.pts || []).length > 1) {
      const n = plainRoad(Lk.name);
      if (!roads.has(n)) roads.set(n, { name: n, links: [], alt: [(P.hi || {})[n], ...(SAY_ROAD[n] || [])].filter(Boolean) });
      // the link's points every ~20 m, as lat / lng
      const ll = [];
      for (let i = 1; i < Lk.pts.length; i++) {
        const [x0, y0] = Lk.pts[i - 1], [x1, y1] = Lk.pts[i], k = Math.max(1, Math.round(Math.hypot(x1 - x0, y1 - y0) / 20));
        for (let j = 0; j < k; j++) ll.push(toLL(x0 + (x1 - x0) * j / k, y0 + (y1 - y0) * j / k));
      }
      ll.push(toLL(...Lk.pts[Lk.pts.length - 1]));
      roads.get(n).links.push({ id: Lk.id, from: Lk.from, to: Lk.to, level: Lk.level || 0, ll });
    }
    const places = [], seen = new Set();
    const addPlace = (name, x, y, kind, alt) => { if (!name || seen.has(name.toLowerCase())) return; seen.add(name.toLowerCase()); places.push(Object.assign({ name, kind, alt: (alt || []).filter(Boolean) }, toLL(x, y))); };
    for (const l of N.labels || []) if (l.text && !l.offmap) addPlace(l.text, l.x, l.y, l.kind, SAY_PLACE[l.text]);
    for (const p of P.places || []) addPlace(p.name, p.x, p.y, p.kind, [p.hi, ...(SAY_PLACE[p.name] || [])]);
    const every = [...roads.keys(), ...places.map(p => p.name)];
    for (const [ph, nm] of Object.entries(mem.learned[areaNow()] || {})) { // a taught name, unless it is also part of another name
      const it = roads.get(nm) || places.find(p => p.name === nm);
      if (it && !every.some(x => x !== nm && norm(x).includes(ph))) it.alt = [...(it.alt || []), ph];
    }
    mapCache = { N, P: (window.SAARTHI_PLACES || {})[me.area], roads: [...roads.values()], places, names: every };
    return mapCache;
  }
  const vocab = () => mapNames().names;
  // the map names in what was heard (at most two: a road and the one it is near)
  function namesIn(t) {
    const M = mapNames(), v = [...M.roads, ...M.places], out = [];
    const a = best(t, v); if (!a) return out;
    out.push({ name: a.name, s: score(t, a.name).s });
    const b = best(t, v.filter(x => x !== a && !x.name.includes(a.name) && !a.name.includes(x.name)));
    if (b) out.push({ name: b.name, s: score(t, b.name).s });
    return out;
  }
  // what was heard, with a misheard road or place name written as the map's name ("Maharaja Ghras and Marg" →
  // "Maharaja Agrasen Marg"). English text only.
  function fixNames(t) {
    if (/[ऀ-ॿ]/.test(t)) return t;
    const M = mapNames(), ws = t.split(' '), taken = ws.map(() => false), edits = [];
    const free = (a, b) => taken.slice(a, b).every(x => !x);
    const cands = [...M.roads, ...M.places].map(x => ({ name: x.name, r: score(t, x.name) })).filter(c => c.r.hit && c.r.s >= 0.3)
      .sort((a, b) => (b.r.s >= 0.99) - (a.r.s >= 0.99) || tokens(b.name).length - tokens(a.name).length || b.r.s - a.r.s);
    for (const { name, r } of cands) {
      const nameToks = tokens(name), nameWords = new Set(norm(name).split(' '));
      let at = null;
      for (let len = 1; len <= ws.length && !at; len++)
        for (let i = 0; i + len <= ws.length; i++) if (free(i, i + len) && (score(ws.slice(i, i + len).join(' '), name).hit || 0) >= r.hit) { at = [i, i + len]; break; }
      if (!at) continue;
      const own = nameToks.filter(x => !GENERIC.has(x));
      if (own.length === 1 && !ws.slice(at[0], at[1]).some(w => ALIAS(norm(w)) === own[0])) continue;
      const part = w => { const k = ALIAS(norm(w)); return k.length >= 2 && nameToks.some(x => x.length >= 2 && same(k, x)); };
      while (at[1] < ws.length && !taken[at[1]] && part(ws[at[1]])) at[1]++;
      while (at[0] > 0 && !taken[at[0] - 1] && part(ws[at[0] - 1])) at[0]--;
      if (r.s < 0.99) {
        const last = nameToks[nameToks.length - 1], first = nameToks.find(x => !GENERIC.has(x));
        if (!first || !same(ALIAS(norm(ws[at[0]])), first)) continue;
        let j = at[1], ok = false;
        for (; j < Math.min(ws.length, at[1] + 3) && !taken[j]; j++) { const k = ALIAS(norm(ws[j])); if (k && same(k, last)) { ok = true; break; } }
        if (!ok || at[1] - at[0] < 1) continue;
        at[1] = j + 1;
      }
      for (let i = at[0]; i < at[1]; i++) taken[i] = true;
      if (ws.slice(at[0], at[1]).every(w => nameWords.has(norm(w)))) continue;
      edits.push([at[0], at[1], name + ((ws[at[1] - 1].match(/[.,!?;:]+$/) || [''])[0])]);
    }
    for (const [a, b, s] of edits.sort((x, y) => y[0] - x[0])) ws.splice(a, b - a, s);
    return ws.join(' ');
  }
  // ---- a road said by name → a point and a stretch on it
  function nearestOn(road, p) { let b = null; for (const L of road.links) for (let i = 0; i < L.ll.length; i++) { const d = G.dist(L.ll[i], p); if (!b || d < b.d) b = { L, i, d }; } return b; }
  function roadMid(road) { // the point of the road nearest the middle of all of it
    let n = 0, la = 0, ln = 0; for (const L of road.links) for (const q of L.ll) { n++; la += q.lat; ln += q.lng; }
    const c = { lat: la / n, lng: ln / n }, b = nearestOn(road, c); return b.L.ll[b.i];
  }
  function crossing(r1, r2) { let b = null; for (const L of r2.links) for (const q of L.ll) { const m = nearestOn(r1, q); if (!b || m.d < b.d) b = { d: m.d, p: m.L.ll[m.i] }; } return b && b.p; }
  function roadNearP(p, max = 300) { let b = null; for (const r of mapNames().roads) { const m = nearestOn(r, p); if (m && m.d <= max && (!b || m.d < b.d)) b = { r, d: m.d }; } return b && b.r; }
  // the stretch of one carriageway around a point, half metres each way (along the road's own links, in its direction)
  function stretch(road, p, half) {
    const n = nearestOn(road, p); if (!n) return null;
    const byFrom = new Map(), byTo = new Map();
    for (const L of road.links) { if (!byFrom.has(L.from)) byFrom.set(L.from, []); byFrom.get(L.from).push(L); if (!byTo.has(L.to)) byTo.set(L.to, []); byTo.get(L.to).push(L); }
    const seen = new Set([n.L]);
    let L = n.L, i = n.i, left = half, b = L.ll[i];
    while (left > 0) {
      if (i < L.ll.length - 1) { left -= G.dist(L.ll[i], L.ll[i + 1]); i++; b = L.ll[i]; continue; }
      const nx = (byFrom.get(L.to) || []).find(x => !seen.has(x) && x.to !== L.from); if (!nx) break; seen.add(nx); L = nx; i = 0;
    }
    L = n.L; i = n.i; left = half; let a = L.ll[i];
    while (left > 0) {
      if (i > 0) { left -= G.dist(L.ll[i], L.ll[i - 1]); i--; a = L.ll[i]; continue; }
      const pv = (byTo.get(L.from) || []).find(x => !seen.has(x) && x.from !== L.to); if (!pv) break; seen.add(pv); L = pv; i = pv.ll.length - 1;
    }
    return { a, b, at: n.L.ll[n.i] };
  }
  // where a command is: "Tulsi Marg", "Dadri Road near DLF Mall", "near Sector 18 metro"
  function whereOf(t, half = 250) {
    const M = mapNames(); if (!M.roads.length) return null;
    const ws = t.split(' '), k = nearAt(t);
    const before = k >= 0 ? ws.slice(0, k).join(' ') : t, after = k >= 0 ? ws.slice(k + 1).join(' ') : '';
    let road = best(before, M.roads, x => x.name, 0.6), place = null;
    if (after) place = best(after, [...M.places, ...M.roads.filter(r => r !== road)], x => x.name, 0.6);
    if (!road && !place) { const it = best(t, [...M.roads, ...M.places], x => x.name, 0.6); if (!it) return null; if (it.links) road = it; else place = it; }
    if (road && !place && k < 0) { const pl = best(t, M.places.filter(p => !road.name.includes(p.name)), x => x.name, 0.8); if (pl) place = pl; }
    let at;
    if (road && place) at = place.links ? crossing(road, place) : place;
    else if (road) at = roadMid(road);
    else { at = place; road = roadNearP(place); }
    if (!road) return { place, point: at };
    const st = stretch(road, at, half);
    return { road, place, point: st.at, a: st.a, b: st.b };
  }
  // a place to drive to: this area's list first, then Google Places
  async function placeOf(q, from) {
    const M = mapNames(), it = best(q, [...M.places, ...M.roads], x => x.name, 0.75);
    if (it) return it.links ? Object.assign({ name: it.name }, roadMid(it)) : { name: it.name, lat: it.lat, lng: it.lng };
    const list = await G.places(q, from).catch(() => []);
    if (!list.length) return null;
    const pl = await G.place(list[0].id); return { name: pl.name, lat: pl.lat, lng: pl.lng };
  }
  const greetName = () => (/^(\S{1,2}\.|Const\.|SI|HC|ASI|Insp\.)$/.test(me.name.split(' ')[0]) ? me.name : me.name.split(' ')[0]);
  const COMMON = {
    greet: () => L(`Hello ${greetName()}! What should I do? You can also ask me what is going on.`, `नमस्ते ${greetName()}! क्या करूँ? आप हालात भी पूछ सकते हैं।`),
    thanks: () => L('You are welcome!', 'आपका स्वागत है!'),
    who: () => L(`I'm SAARTHI, your traffic assistant. Tell me what to do in your own words, in English or Hindi, for example: ${app.examples.slice(0, 3).map(x => '“' + x + '”').join(', ')}.`, `मैं SAARTHI हूँ, आपका ट्रैफ़िक सहायक। अपने शब्दों में बोलिए, जैसे: ${app.examples.slice(0, 3).map(x => '“' + x + '”').join(', ')}।`),
  };
  const COMMON_INTENTS = [
    { name: 'greet', say: ['hello', 'hi there', 'good morning', 'namaste', 'नमस्ते', 'hey saarthi'] },
    { name: 'thanks', say: ['thank you', 'thanks a lot', 'great job', 'shukriya', 'धन्यवाद', 'bahut badhiya'] },
    { name: 'who', say: ['who are you', 'what can you do', 'how do I use you', 'what commands can I give', 'tum kya kar sakte ho', 'तुम कौन हो'] },
  ];
  const Q_COMMON = [[/^(hi|hello|hey|namaste|good (morning|afternoon|evening))/, 'greet'], [/^(thanks|thank you|shukriya|dhanyavad)/, 'thanks'], [/^(who are you|what can you do|tum kaun|aap kaun)/, 'who']];
  const mapType = t => { const m = LV() && LV().map; if (m) m.setMapTypeId(t); };

  // ------------------------------------------------------------------ controller
  function controllerApp() {
    const S = () => LV().state();
    const reportFor = t => { const rs = S().reports; return rs.length ? best(t, rs, r => r.msg.where, 0.6) || rs[0] : null; };
    const advFor = t => { const as = S().advs.filter(a => !a.msg.info); return as.length ? best(t, as, a => a.msg.where || a.msg.title, 0.6) || as[0] : null; };
    const whyName = k => ((LV().REASONS.find(r => r[0] === k) || [, k])[1] || '').toLowerCase();
    const sample = () => (mapNames().roads.slice().sort((a, b) => b.links.length - a.links.length)[0] || { name: 'Tulsi Marg' }).name;
    async function close(t, crash) {
      const w = whereOf(t, crash ? 80 : 250);
      if (!w || !w.a) return L(`Which road? Say its name, for example “close ${sample()} for one hour”. Or pick it on the map in Close a road.`, `कौन सी सड़क? नाम बोलिए, जैसे “${sample()} एक घंटे के लिए बंद करो”।`);
      const reason = crash ? 'crash' : reasonKey(t) || 'other', min = minutesIn(t), mins = min != null ? min : crash ? 30 : 60;
      let d = await LV().closeStretch(w.a, w.b, { reason, mins });
      if (score(t, w.road.name).s >= 0.99 && d.road !== w.road.name) { LV().setDraft({ road: w.road.name }); d = LV().state().draft; } // the name said, when it is the map's own
      mem.road = { text: w.road.name, area: me.area }; saveMem();
      const road = d.road || w.road.name, near = w.place ? ` near ${w.place.name}` : '';
      return ask(`Drafted: ${road}${near} closed for ${fmtMins(mins)} (until about ${clockIn(mins)}), reason ${whyName(reason)}. It is on the map in orange. Close it and send the advisory to drivers?`,
        `ड्राफ़्ट तैयार: ${road} ${fmtMins(mins)} के लिए बंद, कारण ${LRHI[reason] || reason}। मैप पर नारंगी में है। सड़क बंद करके ड्राइवरों को एडवाइजरी भेजूँ?`,
        () => { LV().send(); say(L(`Done: ${road} is closed and the advisory has gone out to the drivers it concerns and the officers of the area.`, `हो गया: ${road} बंद है और एडवाइजरी भेज दी गई।`)); });
    }
    async function ambulance(t) {
      const m = t.match(/\bfrom (.+?)(?: to | tak |$)/) || t.match(/^(?:ambulance )?(.+?) se (.+?)(?: tak|$)/), fromTxt = m ? m[1] : '';
      const toM = t.match(/\bto (?:the )?(.+)$/) || t.match(/ se .+? (.+?) tak/), toTxt = toM ? toM[1] : '';
      const hq = toTxt.replace(/\b(the|nearest|closest|a|any|hospital|aspatal|asptal)\b/g, ' ').replace(/\s+/g, ' ').trim();
      let from = null;
      if (fromTxt) { const w = whereOf(fromTxt, 50); from = w && w.point; }
      if (!from) { const r = S().reports.find(x => /crash|breakdown/.test(x.msg.kind) && x.msg.lat != null); if (r && /\b(there|report|crash|accident|wahan)\b/.test(t)) from = { lat: r.msg.lat, lng: r.msg.lng }; }
      if (!from) { LV().go('amb'); window.SAARTHI_CONTROL.pick('amb'); return L('Where does the ambulance set off? Click the spot on the map, or say for example “ambulance from Sector 18 metro to Max Hospital”.', 'एम्बुलेंस कहाँ से चलेगी? मैप पर उस जगह क्लिक कीजिए, या बोलिए जैसे “सेक्टर 18 मेट्रो से मैक्स हॉस्पिटल तक एम्बुलेंस”।'); }
      const d = await LV().ambulanceTo(from, hq ? `${hq} hospital` : '');
      if (!d || !d.rt) return L('I could not find a hospital and a route from there. Pick them in the Ambulance tab.', 'वहाँ से अस्पताल और रास्ता नहीं मिला। एम्बुलेंस टैब में चुनिए।');
      const sigs = d.sigs.length ? `${d.sigs.length} signal${d.sigs.length === 1 ? '' : 's'} on the way` : 'no signal on the way';
      return ask(`Route ready to ${d.to.name}: ${G.mins(d.rt.duration)} in live traffic, ${G.km(d.rt.total)}, ${sigs}.${d.corridor ? ` With a green corridor it takes about ${G.mins(Math.min(d.rt.duration, Math.max(d.rt.statik * 1.1, d.rt.total / 22)))}.` : ''} Dispatch it${d.corridor ? ' with a green corridor' : ''} and tell drivers on its route?`,
        `${d.to.name} तक रास्ता तैयार: लाइव ट्रैफ़िक में ${G.mins(d.rt.duration)}, ${d.sigs.length} सिग्नल। भेजूँ और रास्ते के ड्राइवरों को बाईं ओर रहने को कहूँ?`,
        () => { const name = d.to.name; LV().dispatchAmb(); say(L(`Dispatched to ${name}. I will ask you to turn each light green about a minute before it gets there.`, `${name} के लिए भेज दी। हर सिग्नल से करीब एक मिनट पहले हरी बत्ती के लिए पूछूँगा।`)); });
    }
    function green(t, ok = true) {
      for (const a of S().ambs) { const sg = a.sigs.find(x => x.asked && !x.state); if (sg) { LV().ambLight(a, sg, ok); return ok ? L(`Marked: ${sg.name} turned green for the ambulance.`, `${sg.name} एम्बुलेंस के लिए हरा।`) : L(`${sg.name} left on normal control.`, `${sg.name} सामान्य पर छोड़ा।`); } }
      const rs = S().sigReqs, r = rs.length ? best(t, rs, x => `${x.msg.road} ${x.msg.sigName}`, 0.6) || rs[0] : null;
      if (r) { LV().answerSig(r, ok); return ok ? L(`Approved: green on ${r.msg.road} at ${r.msg.sigName} for ${r.msg.mins} minutes. ${r.msg.name} has been told; the signal room or the officer there switches the light.`, `मंज़ूर: ${r.msg.sigName} पर ${r.msg.road} के लिए ${r.msg.mins} मिनट हरी बत्ती। ${r.msg.name} को बता दिया।`) : L(`Declined. ${r.msg.name} has been told to ask again in a few minutes.`, `मना कर दिया। ${r.msg.name} को बता दिया।`); }
      return L('No ambulance is waiting for a light, and no officer has asked for a green.', 'कोई एम्बुलेंस या हरी बत्ती का अनुरोध इंतज़ार में नहीं है।');
    }
    function where(t) {
      const w = whereOf(t, 100); if (!w) return null;
      const name = w.place && !w.road ? w.place.name : w.road ? `${w.road.name}${w.place ? ` near ${w.place.name}` : ''}` : w.place.name;
      LV().showAt(w.point, 17); if (w.road) { mem.road = { text: w.road.name, area: me.area }; saveMem(); }
      return L(`Here is ${name}.`, `यह रहा ${name}।`);
    }
    const handle = (t, said) => {
      const st = S();
      if (/^(show|start|turn on)( the)? vehicles|vehicles (on|dikhao)|gaadiyan dikhao/.test(t) && window.SAARTHI_VEHICLES) { window.SAARTHI_VEHICLES.toggle(true); return L('Vehicles on: simulated from the typical traffic for this hour, on the mapped main roads. Zoom in to see them.', 'गाड़ियाँ दिखा दीं: इस समय के सामान्य ट्रैफ़िक से। देखने के लिए ज़ूम कीजिए।'); }
      if (/^(hide|stop|turn off)( the)? vehicles|vehicles (off|hatao)|gaadiyan hatao/.test(t) && window.SAARTHI_VEHICLES) { window.SAARTHI_VEHICLES.toggle(false); return L('Vehicles off.', 'गाड़ियाँ हटा दीं।'); }
      const tabWord = [['sim', /plan ahead|simulat/], ['plan', /planned events?|schedule/], ['close', /close a road tab/], ['amb', /ambulance tab/], ['live', /live tab|^(go )?back$|^home$/]].find(([, re]) => re.test(t));
      if (tabWord && /^(open|go to|show|switch to)?\s*(the )?(plan ahead|planned|close a road tab|ambulance tab|live tab|back|home)/.test(t)) { LV().go(tabWord[0]); return L('Opened.', 'खोल दिया।'); }
      if (/^(decline|reject|refuse|deny)|mana kar|nahi dena|leave it|leave the light/.test(t)) return green(t, false);
      if (/\bgreen\b|hari batti|^approve|manzoor/.test(t) && !/^(close|band)/.test(t)) return green(t, true);
      if (/^(re ?open|open (it|the road|again)|lift)|\bkhol (do|dijiye)\b|^khol|open again/.test(t)) {
        const a = advFor(t); if (!a) return L('No road is closed right now.', 'अभी कोई सड़क बंद नहीं है।');
        return ask(`Reopen ${a.msg.where} and tell the drivers it is open again?`, `${a.msg.where} खोल दूँ और ड्राइवरों को बता दूँ?`, () => { LV().reopen(a); say(L(`${a.msg.where} is open again; drivers who were told have been told it is open.`, `${a.msg.where} फिर खुल गई।`)); });
      }
      if (/^(extend|keep (it|.+) closed)|(more|longer)$|\b(aur|badha)\b/.test(t)) {
        const a = advFor(t); if (!a) return L('No road is closed right now.', 'अभी कोई सड़क बंद नहीं है।');
        const m = minutesIn(t) || 30;
        return ask(`Keep ${a.msg.where} closed ${fmtMins(m)} longer, until about ${new Date(Math.max(Date.now(), a.msg.until || Date.now()) + m * 60e3).toTimeString().slice(0, 5)}?`, `${a.msg.where} ${fmtMins(m)} और बंद रखूँ?`,
          () => { const u = LV().extend(a, m); say(L(`Done: ${a.msg.where} stays closed until ${LV().clock(u)}.`, `हो गया: ${a.msg.where} ${LV().clock(u)} तक बंद।`)); });
      }
      if (/^(send|publish)( the)? advisory|^publish|^notify|advisory bhej|bhej do$|^go ahead/.test(t)) {
        const d = st.draft; if (!d.path.length) return L('There is no draft to send. Say for example “close Tulsi Marg for one hour”.', 'भेजने के लिए कोई ड्राफ़्ट नहीं है।');
        return ask(`Send “${d.title}”: close ${d.road} and tell the drivers it concerns?`, `“${d.title}” भेजूँ?`, () => { const r = d.road; LV().send(); say(L(`Sent: ${r} is closed.`, `भेज दिया: ${r} बंद।`)); });
      }
      if (/^(hold|wait|dont send|do not send|not yet)|abhi mat|ruko/.test(t)) return L('Held: nothing has been sent. The draft stays in Close a road.', 'रोक दिया: कुछ नहीं भेजा। ड्राफ़्ट वहीं है।');
      if (/^draft|advisory (banao|bana do)|report se advisory|make an advisory|turn .*report into/.test(t)) {
        const r = reportFor(t); if (!r) return L('No report is waiting. Say “close” and a road to draft one yourself.', 'कोई रिपोर्ट नहीं है।');
        LV().draftFromReport(r);
        const m = minutesIn(t), rk = reasonKey(t); if (m != null || rk) LV().setDraft(Object.assign({}, m != null ? { mins: m } : {}, rk ? { reason: rk } : {}));
        const d = LV().state().draft;
        return ask(`Drafted from ${r.msg.name}'s report: “${d.title}”, for ${d.mins ? fmtMins(d.mins) : 'until you reopen it'}. Send it?`, `${r.msg.name} की रिपोर्ट से ड्राफ़्ट: “${d.title}”। भेजूँ?`, () => { LV().send(); say(L('Sent. The reporter has been told too.', 'भेज दिया। रिपोर्ट करने वाले को भी बता दिया।')); });
      }
      if (/send (an |the )?(officer|police|constable|marshal)|police bhej|sipahi bhej|^dispatch (police|an officer)/.test(t)) {
        if (!st.officers.length) return L('No officer is online in this area. Log one in in the police app.', 'इस इलाके में कोई पुलिसकर्मी ऑनलाइन नहीं है।');
        const w = whereOf(t, 50);
        if (w && w.point && !/report/.test(t)) { const name = w.road ? w.road.name : w.place.name; const m = LV().sendOfficerTo(name, w.point.lat, w.point.lng, 'Check the traffic', 'Sent by the control room (assistant)'); return m ? L(`Sent ${m.toName} to ${name}.`, `${m.toName} को ${name} भेजा।`) : null; }
        const sig = st.bad[0];
        const r = reportFor(t) ;
        if (r) { if (r.task) return L(`An officer is already on ${r.msg.where}.`, `${r.msg.where} पर पुलिस पहले से जा रही है।`); LV().sendOfficer(r); return L(`Sent the nearest officer to ${r.msg.where}. You will see each step here.`, `${r.msg.where} पर सबसे नज़दीकी पुलिसकर्मी भेजा।`); }
        if (sig) { const m = LV().sendOfficerTo(sig.name, sig.lat, sig.lng, 'Signal not working', 'Manage the traffic by hand until it is repaired.'); return m ? L(`Sent ${m.toName} to the signal at ${sig.name}.`, `${m.toName} को ${sig.name} सिग्नल पर भेजा।`) : null; }
        return L('Where to? Say a road or a place, for example “send an officer to Tulsi Marg”.', 'कहाँ? सड़क या जगह बोलिए।');
      }
      if (/^(dismiss|ignore|acknowledge)|isko hatao|^hatao/.test(t)) { const r = reportFor(t); if (!r) return L('Nothing to dismiss.', 'हटाने को कुछ नहीं है।'); LV().dismiss(r); return L(`Dismissed the report on ${r.msg.where}; ${r.msg.name} has been thanked.`, `${r.msg.where} की रिपोर्ट हटा दी।`); }
      if (/ambulance|emergency vehicle|patient|mareez|marij|green corridor|grin koridor/.test(t)) return ambulance(t);
      if (/crash|accident|collid|takkar|broke down|breakdown/.test(t)) return close(t, true);
      if (/^(close|block|shut|barricade|stop (all )?traffic)|\b(band|rok)\b/.test(t)) return close(t, false);
      if (/^(show|zoom|where is|find)|dikhao|kahan hai|kaha hai/.test(t)) return where(t);
      return null;
    };
    const FEEDS = () => window.SAARTHI_FEEDS;
    const liveLine = () => { // what TomTom shows now, in one sentence
      const F = FEEDS(); if (!F || !F.state.flow) return '';
      const al = F.alerts(); const ago = Math.round((Date.now() - F.state.flow.at) / 60000);
      return al.length ? ` TomTom live (${ago < 1 ? 'just now' : `${ago} min ago`}): ${al.slice(0, 2).map(a => a.head).join('; ')}${al.length > 2 ? `, and ${al.length - 2} more` : ''}.` : ' TomTom live: no stopped traffic on the main roads.';
    };
    const roadSpeed = said => { // "how is the traffic on Dadri Road?"
      const F = FEEDS(), n = namesIn(norm(said || '')).filter(x => x.s >= 0.6)[0];
      if (!F || !n) return null;
      const v = F.speedOn(n.name);
      if (!v) return L(`I have no live speed for ${n.name}: TomTom is checked on the area's main roads only.`, `${n.name} की लाइव स्पीड नहीं है।`);
      return L(`${v.road}: ${v.cur} km/h now, usually ${v.free}. Traffic is ${v.word} (TomTom, ${LV().clock(v.at)}).`, `${v.road}: अभी ${v.cur} किमी/घंटा, आमतौर पर ${v.free}।`);
    };
    const answer = {
      q_road: said => roadSpeed(said) || answer.q_status(),
      q_status: said => { const rs = roadSpeed(said); if (rs) return rs; const s = S(); const cl = s.advs.filter(a => !a.msg.info);
        return L(`${s.citizens.length} citizen${s.citizens.length === 1 ? '' : 's'} online (${s.citizens.filter(c => c.onTrip).length} on a trip), ${s.officers.length} officer${s.officers.length === 1 ? '' : 's'}. ${s.reports.length ? `${s.reports.length} report${s.reports.length === 1 ? '' : 's'} waiting` : 'No report waiting'}${s.sigReqs.length ? `, ${s.sigReqs.length} green request${s.sigReqs.length === 1 ? '' : 's'}` : ''}${s.bad.length ? `, ${s.bad.length} signal${s.bad.length === 1 ? '' : 's'} not working` : ''}. ${cl.length ? `Closed: ${cl.map(a => a.msg.where).join(', ')}.` : 'No road closed.'}${s.ambs.length ? ` ${s.ambs.length} ambulance on the way.` : ''}${liveLine()}`,
          `${s.citizens.length} नागरिक, ${s.officers.length} पुलिसकर्मी ऑनलाइन। ${s.reports.length} रिपोर्ट, ${cl.length} सड़क बंद।`); },
      q_reports: () => { const rs = S().reports, sq = S().sigReqs; if (!rs.length && !sq.length) return L('Nothing needs your attention right now.', 'अभी कुछ ध्यान देने लायक नहीं है।');
        return L([...rs.slice(0, 3).map(r => `${LV().KIND[r.msg.kind] || r.msg.kind} on ${r.msg.where}, from ${r.msg.name} at ${LV().clock(r.msg.at)}${r.task ? ' (officer sent)' : ''}`), ...sq.slice(0, 2).map(r => `${r.msg.name} asks for green on ${r.msg.road} for ${r.msg.mins} min`)].join('. ') + '.', `${rs.length} रिपोर्ट और ${sq.length} हरी बत्ती अनुरोध।`); },
      q_closures: () => { const as = S().advs; if (!as.length) return L('No road is closed and no advisory is out.', 'कोई सड़क बंद नहीं है।'); return L(as.map(a => `${a.msg.info ? a.msg.title : `${a.msg.where} closed`}${a.msg.until ? ` until ${LV().clock(a.msg.until)}` : ''}`).join('; ') + '.', as.map(a => a.msg.where).join(', ') + '।'); },
      q_until: () => { const a = advFor(norm(lastSaid)); if (!a) return L('No road is closed right now.', 'अभी कोई सड़क बंद नहीं है।'); return L(a.msg.until ? `${a.msg.where} is closed until about ${LV().clock(a.msg.until)}.` : `${a.msg.where} stays closed until you reopen it.`, a.msg.until ? `${a.msg.where} करीब ${LV().clock(a.msg.until)} तक बंद है।` : `${a.msg.where} आपके खोलने तक बंद है।`); },
      q_field: () => { const os = S().officers; if (!os.length) return L('No officer is online in this area.', 'कोई पुलिसकर्मी ऑनलाइन नहीं है।'); return L(os.map(o => `${o.name}: ${!o.status || o.status === 'free' ? 'free' : o.status === 'accepted' ? 'on the way to a task' : o.status === 'arrived' ? 'on scene' : o.status === 'sent' ? 'has a new task, not accepted yet' : o.status}${o.detail ? `, ${o.detail}` : ''}`).join('; ') + '.', `${os.length} पुलिसकर्मी ऑनलाइन।`); },
      q_past: () => { const p = S().pastAdvs.slice(0, 3), lg = S().logs.slice(0, 3); if (!p.length && !lg.length) return L('Nothing has happened yet today.', 'आज अभी कुछ नहीं हुआ।'); return L(`${p.length ? `Earlier: ${p.map(a => `${a.msg.title} at ${LV().clock(a.msg.at)}`).join('; ')}. ` : ''}${lg.length ? `Last in the log: ${lg.map(l => `${LV().clock(l.at)} ${l.text}`).join('; ')}.` : ''}`, 'पिछली घटनाएँ लॉग में हैं।'); },
      ...COMMON,
    };
    return {
      hello: `Hello! Tell me what to do, for example “close ${sample()} for one hour because of waterlogging”, or ask “what is going on?”. Hindi works too.`,
      examples: [`Close ${sample()} for 1 hour, waterlogging`, 'Draft advisory from the report', 'Send advisory', 'Crash near Sector 18 metro', 'Ambulance from Sector 18 metro to the nearest hospital', 'Approve the green', 'Send officer', 'What is going on?', 'Show vehicles', 'Satellite view'],
      intents: [
        { name: 'close', prefix: 'close', say: ['close Tulsi Marg for one hour', 'shut down the road near DLF Mall', 'block Dadri Road because of a protest', 'stop all traffic on Maharaja Agrasen Marg', 'there is waterlogging on the road, close it', 'barricade the flyover for two hours', 'Tulsi Marg band karo', 'road ko ek ghante ke liye band kar do', 'paani bhar gaya hai sadak rok do', 'तुलसी मार्ग बंद करो', 'सड़क एक घंटे के लिए बंद कर दो'] },
        { name: 'crash', prefix: 'crash on', say: ['there is an accident on Dadri Road', 'log a crash near Max Hospital', 'two cars collided on the expressway', 'a truck broke down and is blocking the road', 'Dadri road pe accident ho gaya', 'गाड़ियों की टक्कर हुई है', 'एक्सीडेंट हुआ है'] },
        { name: 'ambulance', prefix: 'ambulance', say: ['send an ambulance to the hospital', 'dispatch an emergency vehicle', 'a patient must reach Max Hospital quickly', 'ambulance bhejo', 'एम्बुलेंस भेजो', 'मरीज को अस्पताल पहुंचाना है'] },
        { name: 'draft', prefix: 'draft advisory', say: ['draft an advisory for the report', 'make an advisory from the report', 'prepare a public message about the report', 'turn the officer report into an advisory', 'report se advisory banao', 'रिपोर्ट से एडवाइजरी बनाओ'] },
        { name: 'send', prefix: 'send advisory', say: ['send the advisory', 'publish it to drivers', 'notify the public now', 'go ahead and alert everyone', 'advisory bhej do', 'एडवाइजरी भेजो', 'लोगों को बता दो'] },
        { name: 'hold', prefix: 'hold', say: ["don't send it yet", 'hold the advisory', 'wait, do not publish', 'abhi mat bhejo', 'रुको अभी मत भेजो'] },
        { name: 'officer', prefix: 'send officer', say: ['send an officer there', 'dispatch police to the report', 'ask the constable to go and check', 'sipahi bhejo wahan', 'पुलिस भेजो'] },
        { name: 'green', prefix: 'green', say: ['turn the light green for the ambulance', 'approve the green request', 'give the officer the green signal', 'signal green karo', 'हरी बत्ती कर दो'] },
        { name: 'decline', prefix: 'decline', say: ['decline the request', 'no, not now for the green', 'reject the signal request', 'mana kar do', 'मना कर दो'] },
        { name: 'dismiss', prefix: 'dismiss', say: ['dismiss this alert', 'ignore that report', 'acknowledge it', 'isko hatao'] },
        { name: 'show', prefix: 'show', say: ['show me Tulsi Marg on the map', 'where is Max Hospital', 'zoom to Dadri Road', 'Tulsi Marg dikhao', 'मैप पर दिखाओ'] },
        { name: 'reopen', prefix: 'reopen', say: ['reopen the road', 'open Tulsi Marg again', 'lift the closure', 'the road can be opened now', 'road khol do', 'सड़क खोल दो'] },
        { name: 'extend', prefix: 'extend', say: ['keep it closed for 30 more minutes', 'extend the closure by an hour', 'aur aadha ghanta band rakho', 'closure badha do ek ghanta'] },
        { name: 'q_status', say: ['what is happening right now', 'how is the traffic', 'give me a summary of the situation', 'is everything ok in the area', 'kya chal raha hai', 'traffic kaisa hai abhi', 'क्या हाल है', 'स्थिति बताओ'] },
        { name: 'q_reports', say: ['are there any reports', 'how many reports are open', 'what needs my attention', 'any complaints from the field', 'koi report aayi hai', 'कितनी रिपोर्ट आई हैं'] },
        { name: 'q_past', say: ['what happened earlier', 'tell me the last few incidents', 'pehle kya hua tha', 'पिछली घटनाएँ बताओ'] },
        { name: 'q_until', say: ['how long will it stay closed', 'when will the road open', 'kab tak band rahega', 'कब खुलेगा'] },
        { name: 'q_closures', say: ['which roads are closed', 'what incidents are going on', 'is any road blocked', 'kaun si sadak band hai', 'कौन सी सड़क बंद है'] },
        { name: 'q_field', say: ['which officers are on duty', 'where are the police', 'is any officer free', 'kitne police wale hain', 'पुलिस कहाँ है'] },
        ...COMMON_INTENTS,
      ],
      answer, handle,
      questions: [[/(traffic|speed|jam|moving).*(on|at)|(on|at).*(traffic|speed|jam)|kaisa hai .*(road|marg)|(road|marg).*kaisa/, 'q_road'], [/(how long|until when|kab tak|kab khul)/, 'q_until'], [/(which|what) roads? (are|is) (closed|blocked)|kaun si sadak|any road (closed|blocked)/, 'q_closures'], [/report|attention|complaint/, 'q_reports'],
        [/officer|police|constable|duty/, 'q_field'], [/(earlier|before|last few|pehle|happened)/, 'q_past'], [/(what is (happening|going on)|how is the traffic|status|summary|situation|kya chal|kya haal|kaisa hai)/, 'q_status']],
      context: () => { const s = S(); return { reports: s.reports.length, closed: s.advs.length, officers: s.officers.length, citizens: s.citizens.length }; },
    };
  }

  // ------------------------------------------------------------------ police
  function policeApp() {
    const P = () => LV();
    const RKIND = [['crash', /crash|accident|takkar|collid/], ['tow', /tow|crane|towing|breakdown|broke down/], ['backup', /backup|more (police|officers|men)|reinforce|force chahiye|madad/], ['parking', /park/], ['waterlogging', /water|paani|pani|flood|jalbharav|jal bharav/], ['signal', /signal|light|batti/]];
    const SURVEY = t => (/(not working|kharab|broken|dead|\boff\b|band hai|nahi chal)/.test(t) ? 'broken' : /(blink|flash|yellow|peeli)/.test(t) ? 'flashing' : /(working|theek|chal raha|sahi)/.test(t) ? 'working' : /(no signal|signal nahi hai|there is no signal)/.test(t) ? 'none' : null);
    const sigFor = t => { const sg = P().signals().map(s => Object.assign(s, { alt: s.roads || [] })); return sg.length ? best(t, sg, s => s.name, 0.5) || sg[0] : null; };
    const handle = (t, said) => {
      const task = P().current();
      if (/^(accept|ok i ?ll go|on my way|i am going|main ja raha|ja raha hoon|haan jaata)/.test(t) || /accept/.test(t)) {
        if (!task || task.status !== 'sent') return L('There is no new task to accept.', 'स्वीकार करने को कोई नया काम नहीं है।');
        P().status('accepted'); return L(`Accepted: ${task.msg.title} at ${task.msg.where}. The route in live traffic is on the map.`, `स्वीकार किया: ${task.msg.where}। रास्ता मैप पर है।`);
      }
      if (/^(i ?(have|ve) reached|reached|arrived|i am (at|there)|pahunch|at the spot)/.test(t)) {
        if (!task || task.status === 'sent') return L('Accept a task first.', 'पहले काम स्वीकार कीजिए।');
        P().status('arrived'); return L('Marked on scene. The control room sees it.', 'मौके पर दर्ज किया।');
      }
      if (/(road is clear|cleared|traffic is moving|rasta saaf|saaf hai|khul gay|clear now)/.test(t)) {
        if (!task) return L('You have no task to mark cleared.', 'कोई काम नहीं है।');
        const note = said.replace(/^.*?(clear(ed)?|saaf hai|khul gay\w*)[,.\s]*/i, '').trim();
        P().status('cleared', note); return L('Marked cleared. The control room and the person who reported it are told.', 'साफ़ दर्ज किया। कंट्रोल रूम को बता दिया।');
      }
      if (/^(i )?(can ?t|cannot|busy|decline)|nahi ja sakta|nahin ja sakta/.test(t)) {
        if (!task || task.status !== 'sent') return L('There is no new task to decline.', 'कोई नया काम नहीं है।');
        P().status('declined'); return L('Declined. The control room will send someone else.', 'मना कर दिया।');
      }
      if (/\bgreen\b|hari batti/.test(t)) {
        const sg = sigFor(t); if (!sg) return L('No signal is mapped near you.', 'आपके पास कोई सिग्नल नहीं है।');
        const road = (sg.roads || []).length ? best(t, sg.roads.map(n => ({ name: n })), x => x.name, 0.5) : null, rname = road ? road.name : (sg.roads || [])[0] || sg.name;
        const m = minutesIn(t) || 5, mins = [2, 5, 10].reduce((a, b) => (Math.abs(b - m) < Math.abs(a - m) ? b : a));
        const why = /ambulance|fire|emergency/.test(t) ? 'Ambulance / fire' : /vip|convoy/.test(t) ? 'VIP convoy' : /crash|accident/.test(t) ? 'Clearing a crash' : 'Clear a jam';
        return ask(`Ask the control room for green on ${rname} at ${sg.name} for ${mins} minutes (${why.toLowerCase()})?`, `${sg.name} पर ${rname} के लिए ${mins} मिनट हरी बत्ती माँगूँ?`, () => { P().askGreen(sg, rname, mins, why); say(L('Asked. You will be told the answer.', 'माँग लिया। जवाब आपको बताया जाएगा।')); });
      }
      if (/signal/.test(t) && SURVEY(t) && !/^report/.test(t)) {
        const sg = sigFor(t), stt = SURVEY(t); if (!sg) return L('No signal is mapped near you.', 'आपके पास कोई सिग्नल नहीं है।');
        P().survey(sg, stt); return L(`Thank you: ${sg.name} marked ${({ broken: 'not working', flashing: 'blinking', working: 'working', none: 'no signal here' })[stt]}. The control room sees it now.`, `धन्यवाद: ${sg.name} दर्ज किया।`);
      }
      if (/^(show|open)( the)? (alerts|advisories)|alerts dikhao/.test(t)) { P().show('alerts'); return L('Here are the alerts.', 'ये रहे अलर्ट।'); }
      if (/^report|^there is|^there s|\bhai$|^yahan|need (a )?(tow|backup)|send backup|signal is not working/.test(t) || RKIND.some(([, re]) => re.test(t))) {
        const kind = (RKIND.find(([, re]) => re.test(t)) || ['info'])[0], w = whereOf(t, 30), here = P().here();
        const where = w && w.road ? `${w.road.name}${w.place ? ` near ${w.place.name}` : ''}` : here ? G.roadName(here) : 'your position';
        const name = ({ info: 'Info', crash: 'Crash', tow: 'Tow truck needed', backup: 'Backup needed', signal: 'Signal fault', parking: 'Illegal parking', waterlogging: 'Waterlogging' })[kind];
        return ask(`Send to the control room: ${name.toLowerCase()} at ${where}${kind === 'info' ? `: “${said}”` : ''}?`, `कंट्रोल रूम को भेजूँ: ${where} पर ${name}?`, () => { P().report(kind, said, w && w.road ? where : null); say(L('Sent. It is in their Needs attention list.', 'भेज दिया।')); });
      }
      return null;
    };
    const answer = {
      q_task: () => { const t = P().current(); return t ? L(`${t.msg.title} at ${t.msg.where}${t.msg.note ? `: ${t.msg.note}` : ''}. ${t.status === 'sent' ? 'Say “accept” to take it.' : t.status === 'accepted' ? 'You are on the way.' : 'You are on scene; say “road is clear” when done.'}`, `${t.msg.where}: ${t.msg.title}।`) : L('No task right now. You are on duty and free.', 'अभी कोई काम नहीं है।'); },
      q_beat: () => { const h = P().here(); return h ? L(`You are near ${G.roadName(h)}.`, `आप ${G.roadName(h)} के पास हैं।`) : L('Finding your road…', 'आपकी सड़क ढूँढ रहा हूँ…'); },
      q_alerts: () => { const as = P().advs().filter(a => !a.cleared), ns = P().notices().filter(n => n.end >= Date.now() && n.stage !== 'cancelled'); if (!as.length && !ns.length) return L('No advisory in the area.', 'इलाके में कोई एडवाइजरी नहीं है।'); return L([...as.map(a => a.msg.title), ...ns.map(n => n.title)].join('. ') + '.', [...as.map(a => a.msg.title), ...ns.map(n => n.title)].join('। ')); },
      ...COMMON,
    };
    return {
      hello: 'Hello officer! Say for example “accept the task”, “report waterlogging here”, “ask for green on Tulsi Marg for five minutes” or “the signal is not working”. Hindi works too.',
      examples: ['Accept the task', 'I have reached', 'Road is clear', 'Report waterlogging here', 'Green for Tulsi Marg for 5 minutes', 'The signal is not working', 'Show alerts'],
      intents: [
        { name: 'report', prefix: 'report', say: ['report waterlogging on Tulsi Marg', 'there is a crash here', 'I need a tow truck', 'send backup', 'cars are parked illegally here', 'yahan paani bhar gaya hai', 'yahan accident hua hai', 'यहाँ जलभराव है'] },
        { name: 'accept', prefix: 'accept the task', say: ['accept the task', "ok I'll go", 'I am on my way', 'main ja raha hoon', 'मैं जा रहा हूँ'] },
        { name: 'arrived', prefix: 'reached', say: ['I have reached', 'I am at the spot', 'arrived at the location', 'pahunch gaya', 'मैं पहुँच गया'] },
        { name: 'cleared', prefix: 'road is clear', say: ['the road is clear now', 'traffic is moving again', 'cleared the blockage', 'rasta saaf hai', 'सड़क खुल गई'] },
        { name: 'decline', prefix: "can't", say: ["I can't take this task", 'I am busy', 'main nahi ja sakta', 'मैं नहीं जा सकता'] },
        { name: 'green', prefix: 'request green for', say: ['ask for a green on Tulsi Marg for five minutes', 'I need the signal green for the ambulance', 'request green signal', 'signal green karwao', 'हरी बत्ती चाहिए'] },
        { name: 'survey', prefix: 'signal', say: ['the signal is not working', 'the light is blinking yellow', 'signal is working fine', 'signal kharab hai', 'सिग्नल खराब है'] },
        { name: 'alerts', prefix: 'show alerts', say: ['show the alerts', 'any advisories', 'alerts dikhao'] },
        { name: 'q_task', say: ['what is my task', 'do I have any work', 'what should I do now', 'mera kaam kya hai', 'मेरा काम क्या है'] },
        { name: 'q_beat', say: ['where am I', 'which road am I on', 'main kahan hoon', 'मैं कहाँ हूँ'] },
        { name: 'q_alerts', say: ['any news from the control room', 'are there any advisories', 'any road closed', 'control room se kya aaya', 'कोई एडवाइजरी है'] },
        ...COMMON_INTENTS,
      ],
      answer, handle,
      questions: [[/(my )?task|my work|mera kaam|what should i do/, 'q_task'], [/where am i|which road|kahan hoon|kahaan hoon/, 'q_beat'], [/advisor|alert|news|control room|road closed|any closure/, 'q_alerts']],
      context: () => ({ task: P().current() && P().current().msg.title }),
    };
  }

  // ------------------------------------------------------------------ citizen
  function citizenApp() {
    const C = () => LV();
    const CKIND = [['crash', /crash|accident|takkar|collid/], ['breakdown', /breakdown|broke down|kharab gaadi/], ['parking', /park/], ['jam', /\bjam\b|traffic hai|bheed/], ['signal', /signal|light|batti/], ['waterlogging', /water|paani|pani|flood/], ['pothole', /pothole|gaddha|gadda|khadda/]];
    async function go(t, said) {
      const q = t.replace(/\b(take me to|navigate to|go to|drive me to|i want to go to|i want to go|directions to|route to|mujhe|le chalo|le chal|jana hai|jaana hai|chalo|please|the)\b/g, ' ').replace(/\s+/g, ' ').trim();
      if (!q) return L('Where to? Say a place, for example “take me to Sector 18 metro”.', 'कहाँ जाना है? जगह बोलिए।');
      const fm = q.match(/^from (.+?) to (.+)$/) || q.match(/^(.+?) se (.+?)(?: tak)?$/);
      if (fm && C().demo()) { // "from Film City to Sector 18 metro": where the demo drive starts, too
        const s0 = await placeOf(fm[1], C().pos());
        if (!s0) return L(`I could not find “${fm[1]}”. Type where you start in the From box.`, `“${fm[1]}” नहीं मिला। From में लिखिए।`);
        C().setStart(s0);
        return go(`take me to ${fm[2]}`, said);
      }
      const p = await placeOf(q, C().pos()) || (/[ऀ-ॿ]/.test(said) ? await placeOf(said, C().pos()) : null);
      if (!p) return L(`I could not find “${q}”. Try another name, or type it in the search box.`, `“${q}” नहीं मिला। दूसरा नाम बोलिए।`);
      const rt = await C().goTo(p);
      if (!rt && C().demo() && !C().startSet()) return L(`Going to ${p.name}. Where do you start? Type it in the From box or tap it on the map, or say for example “from Film City to ${p.name}”.`, `${p.name} जाना है। कहाँ से शुरू करेंगे? From में लिखिए या मैप पर टैप कीजिए।`);
      if (!rt) return L(`I could not find a route to ${p.name}.`, `${p.name} का रास्ता नहीं मिला।`);
      return ask(`${p.name}: ${G.mins(rt.duration)} in today's traffic${rt.desc ? `, via ${rt.desc}` : ''}, ${G.km(rt.total)}. Start the trip?`, `${p.name}: आज के ट्रैफ़िक में ${G.mins(rt.duration)}। यात्रा शुरू करूँ?`, () => { C().start(); say(L('Trip started. I will tell you about anything on your route.', 'यात्रा शुरू। रास्ते की हर बात बताऊँगी।')); });
    }
    const handle = (t, said) => {
      const tr = C().trip;
      if (/^(take|use)( the)? (suggested|other|new) (route|way)|way round|doosra raasta|dusra rasta|^yes,? (take|use)/.test(t)) { if (!tr.suggest) return L('There is no suggested route right now.', 'अभी कोई सुझाया रास्ता नहीं है।'); C().take(); return L('Done: you are on the suggested route.', 'हो गया: अब आप सुझाए गए रास्ते पर हैं।'); }
      if (/^keep (my|the) route|same road|stay on|isi raaste|isi raste/.test(t)) { if (!tr.suggest) return L('You are on your route.', 'आप अपने रास्ते पर हैं।'); C().keep(); return L('OK, keeping your route.', 'ठीक है, अपना रास्ता।'); }
      if (/^(start|begin)( the)?( trip| driving)?$|^(lets|let s) go|shuru karo|chalo shuru/.test(t)) { if (tr.on) return L('You are already on the trip.', 'यात्रा चल रही है।'); if (!tr.rt) return L('Where to? Say a place first.', 'पहले जगह बोलिए।'); C().start(); return L('Trip started.', 'यात्रा शुरू।'); }
      if (/^(end|stop|finish)( the)? trip|trip (khatam|band)|yatra khatam/.test(t)) { if (!tr.on) return L('You are not on a trip.', 'आप यात्रा पर नहीं हैं।'); C().end(); return L('Trip ended.', 'यात्रा खत्म।'); }
      if (/^(go )?faster|speed (it )?up|tez|jaldi|quicker/.test(t)) { if (!C().demo()) return L('You are driving with your real GPS; the demo speed does not apply.', 'असली GPS चल रहा है।'); C().fast(10); return L('Demo drive at 10 times speed.', 'डेमो 10 गुना तेज़।'); }
      if (/^(go )?slower|normal speed|dheere/.test(t)) { C().fast(1); return L('Demo drive at normal speed.', 'सामान्य रफ़्तार।'); }
      if (/^report|^there is|^there s|^yahan|\bhai$/.test(t) && CKIND.some(([, re]) => re.test(t))) {
        const kind = (CKIND.find(([, re]) => re.test(t)) || ['other'])[0], h = C().here(), where = h ? G.roadName(h) : 'where you are';
        return ask(`Report ${({ crash: 'a crash', breakdown: 'a breakdown', parking: 'illegal parking', jam: 'a heavy jam', signal: 'a signal not working', waterlogging: 'waterlogging', pothole: 'a pothole' })[kind]} at ${where} to traffic control?`, `${where} पर रिपोर्ट भेजूँ?`, () => { C().report(kind, said); say(L('Sent. You will be told what they do.', 'भेज दिया। आपको बताया जाएगा।')); });
      }
      if (/^(take me|navigate|go to|drive me|i want to go|directions|route to)|le chalo|jana hai|jaana hai/.test(t)) return go(t, said);
      return null;
    };
    const answer = {
      q_eta: () => { const tr = C().trip; return tr.on && tr.rt ? L(`${G.mins(C().eta())} to ${tr.dest ? tr.dest.name : 'arrive'}, ${G.km(Math.max(0, tr.rt.total - tr.d))} left.`, `${G.mins(C().eta())} में पहुँचेंगे।`) : tr.rt ? L(`${G.mins(tr.rt.duration)} to ${tr.dest.name} in today's traffic.`, `${G.mins(tr.rt.duration)} लगेंगे।`) : L('Where to? Say a place first.', 'पहले जगह बोलिए।'); },
      q_route: () => { const h = C().here(), tr = C().trip; return L(`${h && h.road ? `You are on ${h.road}. ` : ''}${tr.rt && tr.rt.desc ? `Your route goes via ${tr.rt.desc}.` : ''}` || 'Finding your road…', h && h.road ? `आप ${h.road} पर हैं।` : 'सड़क ढूँढ रही हूँ…'); },
      q_speed: () => { const a = C().speedAdvice(); return a ? L(a.text, `${a.target} किमी प्रति घंटा रखिए।`) : L('The road ahead is clear: drive normally.', 'आगे रास्ता साफ़ है।'); },
      q_problems: () => { const ca = C().closedAhead(), tr = C().trip, as = C().advs().filter(a => a.told && !a.cleared);
        if (ca != null) return L(`A road is closed ${G.km(Math.max(0, ca - tr.d))} ahead on your route.${tr.suggest ? ' Say “take the suggested route” for the way round.' : ''}`, 'आगे रास्ते पर सड़क बंद है।');
        return as.length ? L(as.map(a => a.msg.title).join('. ') + '.', as.map(a => a.msg.title).join('। ')) : L('Nothing on your route right now.', 'रास्ते में अभी कोई दिक्कत नहीं।'); },
      ...COMMON,
    };
    return {
      hello: 'Hello! Tell me where to go, for example “take me to Sector 18 metro”. During the trip I read every alert aloud; tap the mic and say “yes” to take a suggested way round. Hindi works too.',
      examples: ['Take me to Sector 18 metro', 'Start trip', 'Take the suggested route', 'Keep my route', 'How long will it take?', 'Report waterlogging here', 'Faster', 'End trip'],
      intents: [
        { name: 'go', prefix: 'take me to', say: ['take me to Tulsi Marg', 'I want to go to DLF Mall', 'navigate to the hospital', 'drive me to Sector 18 metro', 'mujhe Tulsi Marg jana hai', 'DLF mall le chalo', 'मुझे तुलसी मार्ग जाना है'] },
        { name: 'start', prefix: 'start trip', say: ['start the trip', "let's go", 'begin driving', 'chalo shuru karo', 'यात्रा शुरू करो'] },
        { name: 'take', prefix: 'take the suggested route', say: ['take the suggested route', 'yes use the other way', 'go the way round', 'haan doosra raasta le lo', 'दूसरा रास्ता ले लो'] },
        { name: 'keep', prefix: 'keep my route', say: ['keep my route', 'no thanks, same road', 'stay on this road', 'nahi isi raaste se chalo', 'इसी रास्ते से चलो'] },
        { name: 'speed', prefix: 'faster', say: ['go faster', 'speed it up', 'make the demo quicker', 'tez chalao', 'जल्दी चलो'] },
        { name: 'end', prefix: 'end trip', say: ['end the trip', 'stop the trip', 'trip khatam karo', 'यात्रा खत्म करो'] },
        { name: 'report', prefix: 'report', say: ['report waterlogging here', 'there is a jam here', 'report an accident', 'there is a pothole', 'yahan jam hai', 'यहाँ गड्ढा है'] },
        { name: 'q_eta', say: ['how long will it take', 'when will I reach', 'how far is it', 'kitna time lagega', 'कितनी देर लगेगी'] },
        { name: 'q_route', say: ['which road am I on', 'what is my route', 'which way am I going', 'main kis road par hoon', 'मैं किस सड़क पर हूँ'] },
        { name: 'q_speed', say: ['how fast should I go', 'what speed should I drive at', 'is there a jam ahead', 'should I slow down', 'kitni speed rakhun', 'कितनी स्पीड रखूँ'] },
        { name: 'q_problems', say: ['is there any problem on my route', 'any alerts for me', 'is the road ahead clear', 'raaste mein koi dikkat hai', 'रास्ते में कोई दिक्कत है'] },
        ...COMMON_INTENTS,
      ],
      answer, handle,
      questions: [[/how long|when will i|how far|kitna time|kitni der|eta/, 'q_eta'], [/which road|my route|which way|kis road|kis sadak/, 'q_route'], [/how fast|what speed|slow down|kitni speed|jam ahead/, 'q_speed'], [/problem|alert|road ahead|dikkat|clear ahead/, 'q_problems']],
      context: () => { const tr = C().trip; return { on: tr.on, to: tr.dest && tr.dest.name }; },
    };
  }

  // ------------------------------------------------------------------ the brain (offline AI, js/brain-worker.js)
  let haveBrain = false;
  fetch('models/Xenova/multilingual-e5-small/config.json', { method: 'HEAD' }).then(r => { haveBrain = r.ok; if (haveBrain && !panel.hidden) brainInit(); }).catch(() => {});
  // Questions are answered from the live situation (app.answer), instantly and correctly.
  const BRAIN_SURE = 0.86; // how close (cosine) a sentence must be to an action's examples to count as that action
  const brain = { w: null, id: 0, jobs: new Map(), embed: false, ex: null, exReady: null };
  function brainInit() {
    if (brain.w || !haveBrain) return;
    try {
      brain.w = new Worker('js/brain-worker.js', { type: 'module' });
      brain.w.onmessage = e => {
        const m = e.data, j = brain.jobs.get(m.id);
        if (m.type === 'ready') { brain[m.what] = true; if (m.what === 'embed') exemplars(); return; }
        if (m.type === 'error') { console.warn('brain:', m.error); status(''); return; }
        if (j) { brain.jobs.delete(m.id); j.res(m); }
      };
      brain.w.onerror = err => { console.warn('brain worker:', err.message); haveBrain = false; for (const j of brain.jobs.values()) j.res({ error: 'worker' }); brain.jobs.clear(); };
      brain.w.postMessage({ type: 'load' });
    } catch (err) { haveBrain = false; }
  }
  const brainCall = msg => new Promise(res => { const id = ++brain.id; brain.jobs.set(id, { res }); brain.w.postMessage({ ...msg, id }); });
  // the example sentences of every action, as meaning vectors (once)
  function exemplars() {
    if (brain.exFor !== areaNow()) { brain.exFor = areaNow(); brain.exReady = null; } // another area: its own names
    if (!brain.exReady) brain.exReady = (async () => {
      const list = app.intents.flatMap(i => i.say.map(s => ({ intent: i.name, s }))).concat(mapExamples());
      const m = await brainCall({ type: 'embed', texts: list.map(x => x.s) });
      if (!m.vectors) throw new Error(m.error || 'no vectors');
      list.forEach((x, k) => { x.v = m.vectors[k]; });
      brain.ex = list;
      return list;
    })().catch(err => { brain.exReady = null; throw err; });
    return brain.exReady;
  }
  // sentences for each action made with this area's own names, so the meaning model knows how commands on this map
  // sound ("Mahamaya Flyover band karo", "take me to Rajiv Chowk")
  const NAME_TEMPL = {
    close: ['close {r} for one hour', '{r} band karo', 'block {r} because of waterlogging'], crash: ['accident on {r}', '{r} par takkar hui hai'],
    show: ['show {p} on the map', '{r} dikhao'], ambulance: ['send an ambulance to {h}'], reopen: ['reopen {r}', '{r} khol do'],
    extend: ['keep {r} closed for 30 more minutes'], go: ['take me to {p}', 'mujhe {p} jana hai', 'navigate to {r}'],
    report: ['report waterlogging on {r}', '{r} par jam hai'], green: ['green for {r} for five minutes'],
  };
  function mapExamples() {
    const M = mapNames(); if (!M.roads.length) return [];
    const roads = M.roads.slice().sort((a, b) => b.links.length - a.links.length).slice(0, 6).map(x => x.name);
    const places = M.places.slice(0, 6).map(x => x.name), hosp = M.places.filter(x => /hospital|medical|clinic/i.test(x.name)).map(x => x.name);
    const out = [];
    for (const i of app.intents) (NAME_TEMPL[i.name] || []).forEach((tp, k) => {
      const pool = /\{h\}/.test(tp) ? hosp : /\{p\}/.test(tp) ? places : roads;
      for (let j = 0; j < Math.min(3, pool.length); j++) out.push({ intent: i.name, s: tp.replace(/\{[rph]\}/, pool[(k * 3 + j) % pool.length]) });
    });
    return out;
  }
  // which action a sentence means: the closest example sentences (best and second-best action, cosine)
  async function understand(said) {
    if (!brain.w || !brain.embed) return null;
    const ex = await exemplars();
    const m = await brainCall({ type: 'embed', texts: [said] });
    if (!m.vectors) return null;
    const v = m.vectors[0], bestBy = {};
    for (const x of ex) { let d = 0; for (let i = 0; i < v.length; i++) d += v[i] * x.v[i]; if (!(bestBy[x.intent] >= d)) bestBy[x.intent] = d; }
    const ranked = Object.entries(bestBy).sort((a, b) => b[1] - a[1]);
    return { intent: ranked[0][0], score: ranked[0][1], second: ranked[1] ? ranked[1][1] : 0 };
  }
  const app = me.role === 'controller' ? controllerApp() : me.role === 'police' ? policeApp() : citizenApp();
  panel.querySelector('.assist-ex').innerHTML = `<span>Try:</span>${app.examples.map(x => `<button>${esc(x)}</button>`).join('')}`;

  // the round bubble at the bottom right (opens the panel above it), and Ctrl + M to talk
  function mount() {
    document.body.appendChild(panel);
    setLang(lang);
    const b = document.createElement('button');
    b.className = 'assist-fab'; b.title = 'AI assistant: give instructions by voice (Ctrl + M)'; b.setAttribute('aria-label', b.title);
    b.innerHTML = '<svg class="i-mic" viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg><svg class="i-x" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
    b.addEventListener('click', () => { if (panel.hidden) { open(true); listen(); } else panel.querySelector('[data-close]').click(); });
    new MutationObserver(() => b.classList.toggle('open', !panel.hidden)).observe(panel, { attributes: true, attributeFilter: ['hidden'] });
    document.body.appendChild(b);
  }
  // The citizen's phone: every notification is read aloud as it pops up (ElevenLabs when set up), so a driver need
  // not look at the screen. A suggested way round also opens the assistant and takes a spoken yes / no.
  let notices = Promise.resolve();
  if (me.role === 'citizen') new MutationObserver(() => {
    for (const card of $$('.push:not(.out)')) {
      if (card.dataset.spoken) continue;
      card.dataset.spoken = '1';
      const body = (card.querySelector('p') || {}).textContent || '', title = (card.querySelector('b') || {}).textContent || 'Notice';
      if (!/Take suggested route/.test(card.textContent)) { notices = notices.then(() => speakOnly(`${title}. ${body.replace(/\.?\s*\n+\s*/g, '. ')}`)); continue; }
      suggestAloud(title, body);
    }
  }).observe(document.body, { childList: true, subtree: true });
  function suggestAloud(title, body) {
    const rest = body.split('\n').slice(1, 3).join(' ');
    HI = HI || lang === 'hi-IN';
    // read aloud, and written in the assistant; the mic is not opened by itself: tap it and say "yes" or "no"
    const text = L(`${title}. ${rest} Tap the mic and say “yes” to take the way round, or “no” to keep your route.`, `आगे रास्ते पर रुकावट: ${title}। ${rest} माइक दबाकर दूसरा रास्ता लेने के लिए “हाँ”, अपना रास्ता रखने के लिए “नहीं” बोलिए।`);
    line('bot', text);
    pending = { run: () => { const b = $$('.push button').find(x => /Take suggested route/.test(x.textContent)) || $('#s-take'); if (b) b.click(); say(L('Done: you are on the suggested route.', 'हो गया: अब आप सुझाए गए रास्ते पर हैं।')); } };
    notices = notices.then(() => speakOnly(text));
  }
  document.addEventListener('keydown', e => { if (e.ctrlKey && (e.key === 'm' || e.key === 'M')) { e.preventDefault(); open(true); listen(); } });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(mount, 0)); else setTimeout(mount, 0);
  window.SAARTHI_ASSIST = { handle, open, norm, score, tokens, understand, fixNames, namesIn, brain, cloud, speakOnly, deepgram, mem, mapExamples, heard: t => heardText(t), context: () => app.context() }; // for checking from the console
})();
