/* ═══════════════════════════════════════════════════════════
   JARVIS — application controller
   ═══════════════════════════════════════════════════════════ */
(() => {
  'use strict';

  const $  = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const TAU = Math.PI * 2;

  /* ─────────── config persistence ─────────── */
  const CFG_KEY = 'jarvis.cfg.v1';
  const HISTORY_KEY = 'jarvis.history.v1';

  const savedCfg = (() => {
    try { return JSON.parse(localStorage.getItem(CFG_KEY)) || {}; }
    catch { return {}; }
  })();

  const cfg = {
    provider: savedCfg.provider || 'local',
    key: savedCfg.key || '',
    model: savedCfg.model || '',
    customUrl: savedCfg.customUrl || '',
    userName: savedCfg.userName || '',
    tts: savedCfg.tts !== false,
    autoListen: !!savedCfg.autoListen
  };

  const saveCfg = () => {
    try { localStorage.setItem(CFG_KEY, JSON.stringify(cfg)); } catch {}
  };

  /* ─────────── brain ─────────── */
  const brain = new JarvisBrain.Brain({
    provider: cfg.provider, key: cfg.key, model: cfg.model,
    customUrl: cfg.customUrl, userName: cfg.userName
  });

  /* ─────────── dom refs ─────────── */
  const el = {
    log: $('#log'), input: $('#input'), form: $('#form'),
    mic: $('#btnMic'), hold: $('#btnHold'), send: $('#btnSend'),
    chips: $('#chips'), canvas: $('#reactor'),
    clockTime: $('#clockTime'), clockDate: $('#clockDate'),
    bigClock: $('#bigClock'), bigSecs: $('#bigSecs'), bigDate: $('#bigDate'),
    badge: $('#hdrBadge'), badgeTxt: $('#hdrBadgeTxt'), engine: $('#hdrEngine'),
    rxStatus: $('#rxStatus'), annoArc: $('#annoArc'), annoTemp: $('#annoTemp'),
    annoFlux: $('#annoFlux'), annoSync: $('#annoSync'), titleSub: $('#titleSub'),
    csEngine: $('#csEngine'), csLatency: $('#csLatency'), csCtx: $('#csCtx'), csHint: $('#csHint'),
    convStatus: $('#convStatus'), toast: $('#toast'),
    modal: $('#modal'), voiceSel: $('#voiceSel'), ttsToggle: $('#ttsToggle'),
    autoListen: $('#autoListen'), providerSel: $('#providerSel'), apiKey: $('#apiKey'),
    modelName: $('#modelName'), customUrl: $('#customUrl'), customBox: $('#customBox'),
    userName: $('#userName'), testOut: $('#testOut'),
    logCount: $('#logCount'), logUptime: $('#logUptime'), logLatency: $('#logLatency'),
    sideLog: $('#sideLog')
  };

  /* ─────────── state ─────────── */
  const state = {
    mode: 'idle',           // idle | listening | thinking | speaking
    level: 0,               // mic level 0..1
    fakeLevel: 0,
    surge: 0,               // arc-core surge 0..1
    turns: 0,
    started: Date.now(),
    speech: null,
    recognition: null,
    recActive: false,
    recFinal: '',
    voices: [],
    audioCtx: null,
    analyser: null,
    micStream: null,
    raf: null,
    t: 0
  };

  /* ═══════════════════════════════════════════════════
     REACTOR CANVAS
     ═══════════════════════════════════════════════════ */
  const cv = el.canvas;
  const ctx = cv.getContext('2d');
  let W = 0, H = 0, DPR = 1;

  function sizeCanvas() {
    const r = cv.getBoundingClientRect();
    DPR = Math.min(window.devicePixelRatio || 1, 2);
    W = Math.max(r.width, 10); H = Math.max(r.height, 10);
    cv.width = Math.round(W * DPR);
    cv.height = Math.round(H * DPR);
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  }
  new ResizeObserver(sizeCanvas).observe(cv);
  sizeCanvas();

  const cx = () => W / 2;
  const cy = () => H / 2;
  const baseR = () => Math.min(W, H) * 0.42;

  function arc(x, y, r, a0, a1, w, color, alpha = 1) {
    ctx.beginPath();
    ctx.arc(x, y, r, a0, a1);
    ctx.strokeStyle = color;
    ctx.globalAlpha = alpha;
    ctx.lineWidth = w;
    ctx.lineCap = 'butt';
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  function drawReactor(t) {
    const X = cx(), Y = cy(), R = baseR();
    ctx.clearRect(0, 0, W, H);

    const mode = state.mode;
    const live = mode === 'listening';
    const busy = mode === 'thinking' || mode === 'speaking';
    const amp = live ? state.level : state.fakeLevel;
    const boost = 1 + state.surge * 0.55;

    // ── ambient glow
    const halo = ctx.createRadialGradient(X, Y, R * 0.05, X, Y, R * 1.28);
    halo.addColorStop(0, `rgba(63,216,240,${(0.055 + amp * 0.12 + (busy ? 0.05 : 0)) * boost})`);
    halo.addColorStop(0.55, 'rgba(42,111,130,0.035)');
    halo.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = halo;
    ctx.fillRect(0, 0, W, H);

    // ── outer tick ring
    const ticks = 120;
    ctx.save();
    ctx.translate(X, Y);
    ctx.rotate(t * 0.045);
    for (let i = 0; i < ticks; i++) {
      const a = (i / ticks) * TAU;
      const major = i % 10 === 0;
      const mid = i % 5 === 0;
      const len = major ? R * 0.075 : mid ? R * 0.045 : R * 0.026;
      const r0 = R * 1.0;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * r0, Math.sin(a) * r0);
      ctx.lineTo(Math.cos(a) * (r0 + len), Math.sin(a) * (r0 + len));
      ctx.strokeStyle = major ? 'rgba(63,216,240,0.60)' : mid ? 'rgba(42,111,130,0.62)' : 'rgba(42,111,130,0.30)';
      ctx.lineWidth = major ? 1.6 : 1;
      ctx.stroke();
    }
    ctx.restore();

    // ── static concentric guide rings
    const rings = [1.0, 0.93, 0.78, 0.52, 0.40, 0.30];
    rings.forEach((f, i) => {
      arc(X, Y, R * f, 0, TAU, i === 0 ? 1.6 : 1,
          i === 0 ? 'rgba(63,216,240,0.55)' : 'rgba(42,111,130,0.45)');
    });

    // ── rotating dashed ring
    ctx.save();
    ctx.translate(X, Y);
    ctx.rotate(-t * 0.14);
    ctx.setLineDash([R * 0.03, R * 0.045]);
    arc(0, 0, R * 0.93, 0, TAU, 1.2, 'rgba(63,216,240,0.62)');
    ctx.setLineDash([]);
    ctx.restore();

    // ── counter-rotating arc groups
    ctx.save();
    ctx.translate(X, Y);
    ctx.rotate(t * 0.22);
    for (let g = 0; g < 3; g++) {
      const a0 = (g / 3) * TAU;
      arc(0, 0, R * 0.86, a0, a0 + TAU / 3 * 0.62, 3, 'rgba(120,238,255,0.95)');
      arc(0, 0, R * 0.86, a0 + TAU / 3, a0 + TAU / 3 * 1.62, 2.4, 'rgba(42,140,166,0.85)');
    }
    ctx.restore();

    ctx.save();
    ctx.translate(X, Y);
    ctx.rotate(-t * 0.3);
    for (let g = 0; g < 4; g++) {
      const a0 = (g / 4) * TAU + 0.3;
      arc(0, 0, R * 0.66, a0, a0 + 0.72, 3.2, 'rgba(140,240,255,0.95)');
      // glowing node at each arc head
      const hx = Math.cos(a0 + 0.72) * R * 0.66, hy = Math.sin(a0 + 0.72) * R * 0.66;
      ctx.beginPath();
      ctx.arc(hx, hy, 2.6, 0, TAU);
      ctx.fillStyle = 'rgba(235,253,255,0.98)';
      ctx.shadowColor = 'rgba(63,216,240,1)';
      ctx.shadowBlur = 16;
      ctx.fill();
      ctx.shadowBlur = 0;
    }
    ctx.restore();

    // ── data arc band
    ctx.save();
    ctx.translate(X, Y);
    ctx.rotate(t * 0.11);
    for (let i = 0; i < 24; i++) {
      const a0 = (i / 24) * TAU;
      const len = 0.05 + (i % 5) * 0.022;
      arc(0, 0, R * 0.70, a0, a0 + len, 4.5,
          i % 3 === 0 ? 'rgba(63,216,240,0.85)' : 'rgba(42,140,166,0.75)');
    }
    ctx.restore();

    // ── radial sweep
    const sweep = t * 0.55;
    const sg = ctx.createConicGradient ? null : null;
    ctx.save();
    ctx.translate(X, Y);
    ctx.rotate(sweep);
    const grad = ctx.createLinearGradient(0, 0, R * 0.86, 0);
    grad.addColorStop(0, 'rgba(63,216,240,0)');
    grad.addColorStop(1, `rgba(63,216,240,${0.20 + amp * 0.35})`);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, R * 0.86, -0.22, 0);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.restore();

    // ── crosshair
    ctx.save();
    ctx.translate(X, Y);
    ctx.globalAlpha = 0.32;
    ctx.strokeStyle = 'rgba(63,216,240,0.5)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(-R * 0.99, 0); ctx.lineTo(-R * 0.42, 0);
    ctx.moveTo(R * 0.42, 0);  ctx.lineTo(R * 0.99, 0);
    ctx.moveTo(0, -R * 0.99); ctx.lineTo(0, -R * 0.42);
    ctx.moveTo(0, R * 0.42);  ctx.lineTo(0, R * 0.99);
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.restore();

    // ── core
    const pulse = 0.5 + 0.5 * Math.sin(t * (busy ? 4.2 : 1.6));
    const coreR = R * (0.20 + amp * 0.05 + pulse * 0.018) * (1 + state.surge * 0.22);
    const cg = ctx.createRadialGradient(X, Y, 0, X, Y, coreR * 2.5);
    cg.addColorStop(0, 'rgba(255,255,255,1)');
    cg.addColorStop(0.10, 'rgba(214,250,255,0.98)');
    cg.addColorStop(0.24, `rgba(63,216,240,${Math.min(1, (0.80 + amp * 0.2) * boost)})`);
    cg.addColorStop(0.52, 'rgba(42,140,166,0.34)');
    cg.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = cg;
    ctx.beginPath();
    ctx.arc(X, Y, coreR * 2.5, 0, TAU);
    ctx.fill();

    // bright inner annulus
    arc(X, Y, coreR * 0.92, 0, TAU, 2.4, 'rgba(210,249,255,0.92)');
    arc(X, Y, coreR * 0.62, 0, TAU, 1.4, 'rgba(63,216,240,0.7)');

    // inner triangle (arc-reactor signature)
    ctx.save();
    ctx.translate(X, Y);
    ctx.rotate(t * 0.1);
    ctx.beginPath();
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * TAU - Math.PI / 2;
      const px = Math.cos(a) * coreR * 1.25, py = Math.sin(a) * coreR * 1.25;
      i ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
    }
    ctx.closePath();
    ctx.strokeStyle = `rgba(240,253,255,${0.72 + amp * 0.28})`;
    ctx.lineWidth = 2;
    ctx.shadowColor = 'rgba(63,216,240,0.9)';
    ctx.shadowBlur = 14;
    ctx.stroke();
    ctx.restore();

    // ── listening ripple
    if (live) {
      for (let i = 0; i < 3; i++) {
        const ph = (t * 0.9 + i * 0.33) % 1;
        arc(X, Y, R * (0.30 + ph * 0.66), 0, TAU, 1.4,
            `rgba(63,216,240,${(1 - ph) * 0.45})`);
      }
    }

    // ── corner brackets
    const b = R * 1.12, bl = R * 0.14;
    ctx.strokeStyle = 'rgba(63,216,240,0.32)';
    ctx.lineWidth = 1;
    [[-1,-1],[1,-1],[-1,1],[1,1]].forEach(([sx, sy]) => {
      ctx.beginPath();
      ctx.moveTo(X + sx * b, Y + sy * b - sy * bl);
      ctx.lineTo(X + sx * b, Y + sy * b);
      ctx.lineTo(X + sx * b - sx * bl, Y + sy * b);
      ctx.stroke();
    });
  }

  function loop(ts) {
    state.t = ts / 1000;
    if (state.surge > 0) state.surge = Math.max(0, state.surge - 0.011);
    // synthetic breathing level when not using the real mic
    if (state.mode !== 'listening') {
      const target = state.mode === 'thinking' ? 0.18 + Math.abs(Math.sin(state.t * 3)) * 0.2 : 0.06 + Math.abs(Math.sin(state.t * 0.9)) * 0.05;
      state.fakeLevel += (target - state.fakeLevel) * 0.08;
    } else {
      state.fakeLevel += (state.level - state.fakeLevel) * 0.35;
    }
    drawReactor(state.t);
    state.raf = requestAnimationFrame(loop);
  }
  state.raf = requestAnimationFrame(loop);

  /* ═══════════════════════════════════════════════════
     CLOCK + TELEMETRY
     ═══════════════════════════════════════════════════ */
  function tickClock() {
    const d = new Date();
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    const ss = String(d.getSeconds()).padStart(2, '0');
    el.clockTime.textContent = `${hh}:${mm}:${ss}`;
    el.bigClock.textContent = `${hh}:${mm}`;
    el.bigSecs.textContent = ss;
    el.clockDate.textContent = d.toLocaleDateString([], { weekday: 'short', day: '2-digit', month: 'short' });
    el.bigDate.textContent = d.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

    const up = Math.floor((Date.now() - state.started) / 1000);
    el.logUptime.textContent =
      `${String(Math.floor(up / 3600)).padStart(2, '0')}:${String(Math.floor(up / 60) % 60).padStart(2, '0')}`;
  }
  setInterval(tickClock, 1000);
  tickClock();

  function tickTelemetry() {
    const cpu = Math.round(8 + Math.random() * 22);
    const mem = Math.round(28 + Math.random() * 14);
    const net = Math.round(4 + Math.random() * 16);
    const react = 62 + Math.round(Math.random() * 18);

    $('#rCpu').textContent = cpu + '%';
    $('#rMem').textContent = mem + '%';
    $('#rNet').textContent = String(net).padStart(2, '0') + '%';
    $('#rReact').textContent = react + '%';
    $('#rBarCpu').style.width = cpu + '%';
    $('#rBarMem').style.width = mem + '%';
    $('#rBarNet').style.width = net + '%';
    $('#rBarReact').style.width = react + '%';

    $('#barCpu').style.width = Math.min(100, cpu + 6) + '%';
    $('#barNet').style.width = Math.min(100, net + 10) + '%';

    el.annoTemp.textContent = (2000 + Math.round(Math.random() * 300)).toLocaleString() + ' K';
    el.annoFlux.textContent = (0.88 + Math.random() * 0.11).toFixed(2);
    el.annoSync.textContent = (94 + Math.round(Math.random() * 6)) + '%';
    el.annoArc.textContent = Math.random() > 0.12 ? 'STABLE' : 'SURGE';

    const reactVal = (94 + Math.random() * 5).toFixed(1);
    $('#mReactor').textContent = reactVal + '%';
    $('#barReactor').style.width = reactVal + '%';
    $('#mThermal').textContent = (29 + Math.round(Math.random() * 6)) + '°C';
    $('#barThermal').style.width = (35 + Math.round(Math.random() * 25)) + '%';
  }
  setInterval(tickTelemetry, 1600);

  /* ═══════════════════════════════════════════════════
     TRANSCRIPT
     ═══════════════════════════════════════════════════ */
  const esc = (s) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  function fmt(text) {
    let s = esc(text);
    s = s.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
    const lines = s.split('\n');
    let out = '', inList = false;
    for (const ln of lines) {
      const li = ln.match(/^\s*(?:[•\-*]|\d+[.)])\s+(.*)$/);
      if (li) { if (!inList) { out += '<ul>'; inList = true; } out += `<li>${li[1]}</li>`; continue; }
      if (inList) { out += '</ul>'; inList = false; }
      out += `<div>${ln || '&nbsp;'}</div>`;
    }
    if (inList) out += '</ul>';
    return out;
  }

  function addMsg(who, text, cls = '') {
    const wrap = document.createElement('div');
    wrap.className = `msg ${cls}`;
    wrap.innerHTML =
      `<div class="msg-av">${who === 'user' ? 'YOU' : 'AI'}</div>` +
      `<div class="msg-b"><span class="who">${who === 'user' ? 'OPERATOR' : 'J.A.R.V.I.S.'}</span>` +
      `<span class="txt">${text}</span></div>`;
    el.log.appendChild(wrap);
    el.log.scrollTop = el.log.scrollHeight;
    return wrap;
  }

  function addThinking() {
    const wrap = document.createElement('div');
    wrap.className = 'msg jarvis';
    wrap.innerHTML =
      `<div class="msg-av">AI</div><div class="msg-b"><span class="who">J.A.R.V.I.S.</span>` +
      `<span class="txt"><span class="thinking"><i></i><i></i><i></i></span></span></div>`;
    el.log.appendChild(wrap);
    el.log.scrollTop = el.log.scrollHeight;
    return wrap;
  }

  function toast(msg) {
    el.toast.textContent = msg;
    el.toast.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { el.toast.hidden = true; }, 2600);
  }

  /* ═══════════════════════════════════════════════════
     STATUS / MODE
     ═══════════════════════════════════════════════════ */
  const MODE_TEXT = {
    idle:      ['READY', 'CORE ONLINE'],
    listening: ['LISTENING', 'AUDIO ACTIVE'],
    thinking:  ['PROCESSING', 'CORE ONLINE'],
    speaking:  ['SPEAKING', 'AUDIO OUT']
  };

  function setMode(m) {
    state.mode = m;
    el.rxStatus.textContent = MODE_TEXT[m][0];
    el.badgeTxt.textContent = MODE_TEXT[m][1];
    el.mic.classList.toggle('live', m === 'listening');
    el.hold.classList.toggle('on', m === 'listening');
    el.convStatus.innerHTML = m === 'listening'
      ? '<i class="dot dot-pulse"></i>CAPTURING'
      : m === 'thinking'
        ? '<i class="dot dot-pulse"></i>COMPUTING'
        : '<i class="dot dot-pulse"></i>CHANNEL OPEN';
    if (m === 'listening') el.titleSub.textContent = 'Listening, sir.';
    else if (m === 'thinking') el.titleSub.textContent = 'Processing, sir.';
    else if (m === 'speaking') el.titleSub.textContent = 'Speaking, sir.';
    else el.titleSub.textContent = 'Awaiting command, sir.';
  }

  /* ═══════════════════════════════════════════════════
     SPEECH OUTPUT
     ═══════════════════════════════════════════════════ */
  function loadVoices() {
    if (!('speechSynthesis' in window)) return;
    state.voices = speechSynthesis.getVoices() || [];
    el.voiceSel.innerHTML = '';
    const en = state.voices.filter(v => /^en/i.test(v.lang));
    const pool = en.length ? en : state.voices;
    if (!pool.length) { el.voiceSel.innerHTML = '<option>No voices available</option>'; return; }

    // Prefer a measured British male voice — the JARVIS register.
    const prefer = ['daniel', 'arthur', 'oliver', 'george', 'guy', 'james', 'ryan', 'brian'];
    const scored = pool.map(v => {
      let s = 0;
      if (/en-GB/i.test(v.lang)) s += 10;
      const n = v.name.toLowerCase();
      prefer.forEach((p, i) => { if (n.includes(p)) s += 8 - i * 0.6; });
      if (/male/i.test(v.name)) s += 2;
      if (n.includes('google')) s += 3;
      return { v, s };
    }).sort((a, b) => b.s - a.s);

    scored.forEach(({ v }) => {
      const o = document.createElement('option');
      o.value = v.name;
      o.textContent = `${v.name} (${v.lang})`;
      el.voiceSel.appendChild(o);
    });
    const best = scored[0].v;
    el.voiceSel.value = best.name;
    $('#rVoice').textContent = best.lang;
  }
  if ('speechSynthesis' in window) {
    loadVoices();
    speechSynthesis.onvoiceschanged = loadVoices;
    // some engines populate the list asynchronously without firing the event
    [250, 1000, 2500].forEach(d => setTimeout(loadVoices, d));
  } else {
    el.csHint.textContent = 'TTS unavailable';
    $('#rVoice').textContent = 'N/A';
  }

  function speak(text) {
    if (!cfg.tts || !('speechSynthesis' in window)) return;
    try {
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text.replace(/[*`#>•]/g, '').slice(0, 900));
      const v = state.voices.find(x => x.name === el.voiceSel.value);
      if (v) { u.voice = v; u.lang = v.lang; }
      u.rate = 0.98; u.pitch = 0.92; u.volume = 1;
      u.onstart = () => setMode('speaking');
      u.onend = () => { if (state.mode === 'speaking') setMode('idle'); };
      u.onerror = () => { if (state.mode === 'speaking') setMode('idle'); };
      speechSynthesis.speak(u);
    } catch { /* ignore */ }
  }

  /* ═══════════════════════════════════════════════════
     SPEECH INPUT
     ═══════════════════════════════════════════════════ */
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;

  function initRecognition() {
    if (!SR) {
      $('#mAsr').textContent = 'UNAVAILABLE';
      $('#mAsr').classList.add('off');
      el.csHint.textContent = 'Type only';
      el.mic.title = 'Speech recognition is not supported in this browser';
      return;
    }
    const r = new SR();
    r.continuous = false;
    r.interimResults = true;
    r.lang = navigator.language || 'en-GB';
    r.maxAlternatives = 1;

    r.onstart = () => { state.recActive = true; state.recFinal = ''; setMode('listening'); };

    r.onresult = (ev) => {
      let interim = '', final = '';
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const res = ev.results[i];
        if (res.isFinal) final += res[0].transcript;
        else interim += res[0].transcript;
      }
      if (interim) {
        el.input.value = interim;
        el.input.placeholder = 'Listening…';
      }
      if (final) {
        el.input.value = final;
        state.recFinal = final;
      }
    };

    r.onerror = (ev) => {
      state.recActive = false;
      setMode('idle');
      if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
        toast('Microphone permission denied');
        $('#mAsr').textContent = 'BLOCKED';
        $('#mAsr').classList.add('bad');
      } else if (ev.error === 'network') {
        toast('Speech service unreachable — type instead');
      } else if (ev.error !== 'aborted' && ev.error !== 'no-speech') {
        toast('Speech recognition error: ' + ev.error);
      }
      stopMeter();
    };

    r.onend = () => {
      state.recActive = false;
      stopMeter();
      if (state.mode === 'listening') setMode('idle');
      const txt = (state.recFinal || el.input.value || '').trim();
      el.input.placeholder = 'Speak or type a command…';
      if (txt && state.recFinal) {
        submit(txt);
      } else if (txt && !state.recFinal) {
        el.input.value = txt;
      }
    };

    state.recognition = r;
  }
  initRecognition();

  /* --- mic level meter --- */
  async function startMeter() {
    try {
      if (!state.audioCtx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        state.audioCtx = new AC();
      }
      if (state.audioCtx.state === 'suspended') await state.audioCtx.resume();
      if (!state.micStream) {
        state.micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      }
      const src = state.audioCtx.createMediaStreamSource(state.micStream);
      const an = state.audioCtx.createAnalyser();
      an.fftSize = 512;
      src.connect(an);
      state.analyser = an;
      state._buf = new Uint8Array(an.frequencyBinCount);
      state._meterOn = true;
    } catch { state._meterOn = false; }
  }
  function stopMeter() { state._meterOn = false; state.level = 0; }

  function pollMeter() {
    if (!state._meterOn || !state.analyser) return;
    state.analyser.getByteFrequencyData(state._buf);
    let sum = 0;
    for (let i = 0; i < 60; i++) sum += state._buf[i];
    const v = Math.min(1, (sum / 60 / 255) * 2.6);
    state.level += (v - state.level) * 0.35;
  }
  setInterval(pollMeter, 50);

  function startListening() {
    if (!state.recognition) { toast('Speech recognition unavailable in this browser'); return; }
    try {
      state.recognition.start();
      startMeter();
    } catch { /* already started */ }
  }
  function stopListening() {
    try { state.recognition && state.recognition.stop(); } catch {}
    stopMeter();
  }

  el.mic.addEventListener('click', () => {
    if (state.mode === 'listening') { stopListening(); }
    else { stopSpeaking(); startListening(); }
  });

  /* push-to-talk */
  let holding = false;
  const holdStart = (e) => {
    e.preventDefault();
    if (holding) return;
    holding = true;
    stopSpeaking();
    startListening();
  };
  const holdEnd = () => { if (holding) { holding = false; stopListening(); } };
  el.hold.addEventListener('mousedown', holdStart);
  el.hold.addEventListener('touchstart', holdStart, { passive: false });
  window.addEventListener('mouseup', holdEnd);
  window.addEventListener('touchend', holdEnd);

  function stopSpeaking() { try { speechSynthesis.cancel(); } catch {} if (state.mode === 'speaking') setMode('idle'); }

  /* ═══════════════════════════════════════════════════
     CONVERSATION
     ═══════════════════════════════════════════════════ */
  async function submit(text) {
    const msg = (text ?? el.input.value).trim();
    if (!msg) return;
    el.input.value = '';
    el.input.placeholder = 'Speak or type a command…';

    addMsg('user', fmt(msg), 'user');
    state.turns++;
    el.logCount.textContent = String(state.turns).padStart(3, '0');

    const th = addThinking();
    setMode('thinking');

    const t0 = performance.now();
    let out = null;

    // live token streaming when an LLM is configured
    const canStream = brain.cfg.provider !== 'local' && brain.cfg.key;
    if (canStream) {
      brain.onDelta = (d) => {
        const span = th.querySelector('.txt');
        if (span.dataset.acc === undefined) span.dataset.acc = '';
        span.dataset.acc += d;
        span.innerHTML = fmt(span.dataset.acc);
        el.log.scrollTop = el.log.scrollHeight;
      };
    }

    try {
      out = await brain.ask(msg);
    } catch (e) {
      out = { text: `A fault occurred, sir: ${e.message}`, source: 'error' };
    }
    brain.onDelta = null;

    const ms = Math.round(performance.now() - t0);
    el.logLatency.textContent = ms + 'ms';
    el.csLatency.textContent = ms + 'ms';

    th.remove();
    addMsg('jarvis', fmt(out.text));

    const count = brain.history.length;
    el.csCtx.textContent = count + ' msg';

    if (out.source && out.source !== 'local' && out.source !== 'error') {
      el.csEngine.textContent = out.source.toUpperCase();
      el.engine.innerHTML = 'ENGINE <b>' + out.source.toUpperCase() + '</b>';
    } else if (out.source === 'error') {
      el.csEngine.textContent = 'ERROR';
    }

    setMode('idle');
    speak(out.text);
    persistHistory();
  }

  el.form.addEventListener('submit', (e) => { e.preventDefault(); submit(); });

  el.chips.addEventListener('click', (e) => {
    const b = e.target.closest('.chip');
    if (!b) return;
    submit(b.textContent.trim());
  });

  /* history persistence */
  function persistHistory() {
    try {
      const slim = brain.history.slice(-40);
      localStorage.setItem(HISTORY_KEY, JSON.stringify(slim));
    } catch {}
  }
  function restoreHistory() {
    try {
      const h = JSON.parse(localStorage.getItem(HISTORY_KEY)) || [];
      if (!h.length) return false;
      h.forEach(m => addMsg(m.role === 'user' ? 'user' : 'jarvis', fmt(m.content), m.role === 'user' ? 'user' : ''));
      state.turns = h.filter(m => m.role === 'user').length;
      el.logCount.textContent = String(state.turns).padStart(3, '0');
      return true;
    } catch { return false; }
  }

  /* ═══════════════════════════════════════════════════
     BRAIN EVENTS
     ═══════════════════════════════════════════════════ */
  brain.onEvent((name, data) => {
    if (name === 'diagnostics') {
      $$('[data-row]').forEach((row, i) => {
        const bar = row.querySelector('.bar i');
        if (!bar) return;
        bar.style.transition = 'none';
        bar.style.width = '0%';
        setTimeout(() => {
          bar.style.transition = 'width .55s cubic-bezier(.22,1,.36,1)';
          bar.style.width = (30 + Math.random() * 68).toFixed(0) + '%';
        }, 90 + i * 110);
      });
      toast('Diagnostic sweep initiated');
    }
    if (name === 'timer') {
      const secs = data.seconds;
      toast(`Timer set — ${data.label}`);
      setTimeout(() => {
        addMsg('jarvis', fmt(`⏱ **Timer complete.** ${data.label} has elapsed, sir.`));
        speak(`Timer complete. ${data.label} has elapsed, sir.`);
        toast('Timer complete');
      }, secs * 1000);
    }
    if (name === 'weather') {
      el.annoArc.textContent = 'WEATHER';
      setTimeout(() => { el.annoArc.textContent = 'STABLE'; }, 3000);
    }
  });

  /* ═══════════════════════════════════════════════════
     ARC CORE ENGAGE
     ═══════════════════════════════════════════════════ */
  const btnEngage = $('#btnEngage');
  if (btnEngage) {
    btnEngage.addEventListener('click', () => {
      state.surge = 1;
      btnEngage.classList.add('on');
      setTimeout(() => btnEngage.classList.remove('on'), 1400);
      el.annoFlux.textContent = (1.28).toFixed(2);
      el.annoArc.textContent = 'SURGE';
      setTimeout(() => { el.annoArc.textContent = 'STABLE'; }, 4200);
      addMsg('user', fmt('Engage the arc core, sir.'), 'user');
      const line = 'Arc core at full output, sir. Clean power at one hundred percent — and not a flicker out of place.';
      addMsg('jarvis', fmt(line));
      speak(line);
    });
  }

  /* ═══════════════════════════════════════════════════
     SETTINGS
     ═══════════════════════════════════════════════════ */
  function openModal() {
    el.providerSel.value = cfg.provider;
    el.apiKey.value = cfg.key;
    el.modelName.value = cfg.model;
    el.customUrl.value = cfg.customUrl;
    el.userName.value = cfg.userName;
    el.customBox.hidden = cfg.provider !== 'custom';
    el.modal.hidden = false;
  }
  function closeModal() { el.modal.hidden = true; }

  $('#btnSettings').addEventListener('click', openModal);
  $('#btnCloseModal').addEventListener('click', closeModal);
  el.modal.addEventListener('click', (e) => { if (e.target === el.modal) closeModal(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });

  el.providerSel.addEventListener('change', () => {
    el.customBox.hidden = el.providerSel.value !== 'custom';
    const p = el.providerSel.value;
    const def = JarvisBrain.PROVIDERS[p];
    if (def) {
      el.modelName.placeholder = def.model;
      if (!el.modelName.value) el.modelName.value = '';
    }
  });

  $('#btnSave').addEventListener('click', () => {
    cfg.provider = el.providerSel.value;
    cfg.key = el.apiKey.value.trim();
    cfg.model = el.modelName.value.trim();
    cfg.customUrl = el.customUrl.value.trim();
    cfg.userName = el.userName.value.trim();
    cfg.tts = el.ttsToggle.checked;
    cfg.autoListen = el.autoListen.checked;
    brain.setConfig({ provider: cfg.provider, key: cfg.key, model: cfg.model, customUrl: cfg.customUrl, userName: cfg.userName });
    saveCfg();
    const label = cfg.provider === 'local' ? 'LOCAL' : cfg.provider.toUpperCase();
    el.csEngine.textContent = label;
    el.engine.innerHTML = 'ENGINE <b>' + label + '</b>';
    closeModal();
    toast('Configuration saved');
    addMsg('jarvis', fmt(cfg.provider === 'local'
      ? `Configuration saved. I am running on the **local engine**, sir — fully offline. If you wish me to think harder, add a provider key in settings.`
      : `Configuration saved. I am now routed through **${label}**, sir. The key remains on this device.`));
  });

  $('#btnClear').addEventListener('click', () => {
    el.log.innerHTML = '';
    brain.history = [];
    state.turns = 0;
    el.logCount.textContent = '000';
    try { localStorage.removeItem(HISTORY_KEY); } catch {}
    toast('Transcript cleared');
  });

  $('#btnTest').addEventListener('click', async () => {
    el.testOut.textContent = 'Testing…';
    const p = el.providerSel.value;
    if (p === 'local') { el.testOut.textContent = 'Local engine ready — no test needed.'; return; }
    if (!el.apiKey.value.trim() && p !== 'custom') { el.testOut.textContent = 'API key required.'; return; }
    try {
      brain.setConfig({ provider: p, key: el.apiKey.value.trim(), model: el.modelName.value.trim(), customUrl: el.customUrl.value.trim() });
      const t0 = performance.now();
      const out = await brain.callLLM();
      el.testOut.textContent = `OK — ${Math.round(performance.now() - t0)}ms — "${out.slice(0, 60)}"`;
    } catch (e) {
      el.testOut.textContent = 'FAILED — ' + e.message;
    }
  });

  el.ttsToggle.addEventListener('change', () => { cfg.tts = el.ttsToggle.checked; saveCfg(); if (!cfg.tts) stopSpeaking(); });
  el.autoListen.addEventListener('change', () => { cfg.autoListen = el.autoListen.checked; saveCfg(); });

  /* ═══════════════════════════════════════════════════
     BOOT
     ═══════════════════════════════════════════════════ */
  el.ttsToggle.checked = cfg.tts;
  el.autoListen.checked = cfg.autoListen;
  el.csEngine.textContent = cfg.provider === 'local' ? 'LOCAL' : cfg.provider.toUpperCase();
  el.engine.innerHTML = 'ENGINE <b>' + (cfg.provider === 'local' ? 'LOCAL' : cfg.provider.toUpperCase()) + '</b>';

  if (!restoreHistory()) {
    const hour = new Date().getHours();
    const greet = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
    addMsg('jarvis', fmt(
      `${greet}, sir. **J.A.R.V.I.S.** is online and at your disposal.\n\n` +
      `All subsystems are reporting green. I can answer questions, pull live weather, run diagnostics, ` +
      `do arithmetic, set timers, and hold a conversation — and I will *speak* as well as listen.\n\n` +
      `Tap the microphone or hold the mic button on the input bar to talk to me.`
    ));
  }

  setMode('idle');
  setTimeout(() => {
    if (!cfg.autoListen && 'speechSynthesis' in window) {
      speak('All systems online, sir. Standing by.');
    }
  }, 900);

  window.addEventListener('beforeunload', () => { try { speechSynthesis.cancel(); } catch {} });

})();
