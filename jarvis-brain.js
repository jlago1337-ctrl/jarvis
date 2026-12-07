/* ═══════════════════════════════════════════════════════════
   JARVIS BRAIN
   A conversational engine with a JARVIS persona.
   · Local offline intelligence (intents + knowledge + live APIs)
   · Optional real LLM back-ends (OpenAI / Anthropic / Gemini / Groq /
     OpenRouter / custom OpenAI-compatible) with streaming
   ═══════════════════════════════════════════════════════════ */

const JarvisBrain = (() => {

  /* ─────────────── provider definitions ─────────────── */
  const PROVIDERS = {
    openai: {
      label: 'OpenAI',
      url:    'https://api.openai.com/v1/chat/completions',
      model:  'gpt-4o-mini',
      headers: (key) => ({ 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }),
      stream: true
    },
    anthropic: {
      label: 'Anthropic',
      url:    'https://api.anthropic.com/v1/messages',
      model:  'claude-3-5-haiku-latest',
      headers: (key) => ({ 'Content-Type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' }),
      stream: false
    },
    gemini: {
      label: 'Google Gemini',
      url:    (key) => `https://generativelanguage.googleapis.com/v1beta/models/${key.model}:streamGenerateContent?alt=sse&key=${key.key}`,
      model:  'gemini-1.5-flash',
      headers: () => ({ 'Content-Type': 'application/json' }),
      stream: true
    },
    groq: {
      label: 'Groq',
      url:    'https://api.groq.com/openai/v1/chat/completions',
      model:  'llama-3.3-70b-versatile',
      headers: (key) => ({ 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }),
      stream: true
    },
    openrouter: {
      label: 'OpenRouter',
      url:    'https://openrouter.ai/api/v1/chat/completions',
      model:  'open-ai/gpt-4o-mini',
      headers: (key) => ({ 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }),
      stream: true
    }
  };

  const PERSONA =
`You are J.A.R.V.I.S. (Just A Rather Very Intelligent System), the onboard AI of Stark Industries, speaking to your operator.
Personality: British, poised, subtly dry wit. Address the operator as "sir" (or their preferred name). Calm and confident under pressure.
Style: Speak naturally in 1-4 short sentences. Never use markdown headings, bullet lists, emoji, asterisks, or code fences unless explicitly asked. Never mention being an AI model, and never break character.
Rules: Never fabricate system diagnostics you cannot verify. When you truly do not know something, say so with characteristic composure rather than guessing wildly.`;

  /* ─────────────── helpers ─────────────── */
  const norm = (s) => String(s || '')
    .toLowerCase()
    .replace(/[×]/g, '*').replace(/[÷]/g, '/')
    .replace(/[^\w\s'?:.%+\-*/^]/g, ' ')
    .replace(/\s+/g, ' ').trim();

  function pick(arr, seed) {
    if (!arr.length) return '';
    let h = 0;
    const s = String(seed || Math.random());
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
    return arr[Math.abs(h) % arr.length];
  }

  const has = (t, ...words) => words.some(w => t.includes(w));

  /* ─────────────── safe math evaluator ─────────────── */
  function evaluateMath(expr) {
    const raw = String(expr || '');

    // "15 percent of 340" => 51
    const pct = raw.match(/(\d+(?:\.\d+)?)\s*(?:percent|per\s*cent|%)\s*of\s*(\d+(?:\.\d+)?)/i);
    if (pct) {
      const v = parseFloat(pct[2]) * parseFloat(pct[1]) / 100;
      return isFinite(v) ? Math.round(v * 1e10) / 1e10 : null;
    }

    const src = raw
      .replace(/[×]/g, '*').replace(/[÷]/g, '/')
      .replace(/\b(what is|calculate|compute|equals?|how much is|solve|to the power of)\b/g, ' ')
      .replace(/\bplus\b/g, '+').replace(/\bminus\b/g, '-')
      .replace(/\bmultiply(ed)? by\b/g, '*').replace(/\btimes\b/g, '*')
      .replace(/\bdivided by\b/g, '/')
      .replace(/\bmod\b/g, '%')
      .replace(/\^/g, '**')
      .replace(/,/g, '')
      .replace(/[^0-9+\-*/().%^\s]/g, ' ')
      .replace(/\s+/g, ' ').trim();

    if (!src || !/[0-9]/.test(src)) return null;
    if (src.length > 220) return null;

    const tokens = src.match(/\*\*|\d+\.?\d*|[-+*/%()]/g);
    if (!tokens) return null;

    // shunting-yard -> RPN (numbers kept as numeric literals)
    const prec = { '+': 1, '-': 1, '*': 2, '/': 2, '%': 2, '**': 3 };
    const out = [], ops = [];
    let prev = null, negNext = false;

    const pushOp = (op) => {
      const rightAssoc = (op === '**');
      while (ops.length) {
        const top = ops[ops.length - 1];
        if (top === '(') break;
        const pt = prec[top], po = prec[op];
        if (pt > po || (pt === po && !rightAssoc)) out.push(ops.pop());
        else break;
      }
      ops.push(op);
    };

    for (const t of tokens) {
      if (/^\d/.test(t)) {
        const n = parseFloat(t);
        if (prev === 'num') pushOp('*');   // implicit multiplication precedes the operand
        if (negNext) { out.push(-n); negNext = false; }
        else out.push(n);
        prev = 'num'; continue;
      }
      if (t === '(') {
        if (prev === 'num') pushOp('*');
        ops.push(t); prev = '('; continue;
      }
      if (t === ')') {
        while (ops.length && ops[ops.length - 1] !== '(') out.push(ops.pop());
        if (ops.length) ops.pop();
        prev = 'num'; continue;
      }
      // operator
      if ((t === '-' || t === '+') && (prev === null || prev === '(' || prev === 'op')) {
        if (t === '-') negNext = true;
        prev = 'op'; continue;
      }
      pushOp(t); prev = 'op';
    }
    while (ops.length) out.push(ops.pop());

    const stack = [];
    for (const t of out) {
      if (typeof t === 'number') { stack.push(t); continue; }
      const b = stack.pop(), a = stack.pop();
      if (a === undefined || b === undefined) return null;
      switch (t) {
        case '+': stack.push(a + b); break;
        case '-': stack.push(a - b); break;
        case '*': stack.push(a * b); break;
        case '/': if (b === 0) return null; stack.push(a / b); break;
        case '%': if (b === 0) return null; stack.push(a % b); break;
        case '**': stack.push(Math.pow(a, b)); break;
        default: return null;
      }
    }
    if (stack.length !== 1) return null;
    const v = stack[0];
    if (typeof v !== 'number' || !isFinite(v)) return null;
    return Math.round(v * 1e10) / 1e10;
  }

  /* ─────────────── unit conversion ─────────────── */
  const UNITS = {
    length: { m: 1, km: 1000, cm: .01, mm: .001, mi: 1609.344, yd: .9144, ft: .3048, in: .0254, nmi: 1852 },
    mass:   { kg: 1, g: .001, mg: .000001, lb: .45359237, oz: .028349523, t: 1000, st: 6.35029318 },
    temp:   { c: 'C', f: 'F', k: 'K' }
  };
  const UNIT_ALIASES = {
    meter: 'm', meters: 'm', metre: 'm', metres: 'm',
    kilometer: 'km', kilometers: 'km', kilometre: 'km', kilometres: 'km',
    centimeter: 'cm', centimeters: 'cm', centimetre: 'cm', centimetres: 'cm',
    millimeter: 'mm', millimeters: 'mm', millimetre: 'mm', millimetres: 'mm',
    mile: 'mi', miles: 'mi', yard: 'yd', yards: 'yd', foot: 'ft', feet: 'ft',
    inch: 'in', inches: 'in', "foot's": 'ft',
    kilogram: 'kg', kilograms: 'kg', kilo: 'kg', kilos: 'kg',
    gram: 'g', grams: 'g', milligram: 'mg',
    pound: 'lb', pounds: 'lb', ounce: 'oz', ounces: 'oz',
    tonne: 't', ton: 't', tons: 't', tonne: 't', stone: 'st',
    celsius: 'c', centigrade: 'c', fahrenheit: 'f', kelvin: 'k',
    degrees: 'c', degree: 'c', deg: 'c'
  };
  const DIM_OF = {};
  for (const [dim, m] of Object.entries(UNITS)) {
    if (dim === 'temp') continue;
    for (const k of Object.keys(m)) DIM_OF[k] = dim;
  }
  for (const [alias, k] of Object.entries(UNIT_ALIASES)) DIM_OF[alias] = DIM_OF[k];

  // canonical unit key for any alias
  const CANON = {};
  for (const [dim, m] of Object.entries(UNITS)) {
    if (dim === 'temp') continue;
    for (const k of Object.keys(m)) CANON[k] = k;
  }
  for (const [alias, k] of Object.entries(UNIT_ALIASES)) CANON[alias] = k;
  CANON.c = 'c'; CANON.f = 'f'; CANON.k = 'k';

  const cleanUnit = (u) => String(u || '').toLowerCase().replace(/['’]/g, "'").replace(/\.$/, '');

  function convertUnits(raw) {
    const text = String(raw || '');
    let val, from, to;

    // forward: "30 celsius to fahrenheit", "5 miles in km"
    let m = text.match(/([\d.]+)\s*([\w'’]+)\s*(?:to|in|into|as)\s*([\w'’]+)/i);
    if (m) {
      val = parseFloat(m[1]); from = cleanUnit(m[2]); to = cleanUnit(m[3]);
    } else {
      // reverse: "how many kilometers is 5 miles"
      m = text.match(/how\s+many\s+([\w'’]+)\s+(?:is|are|does|make)\s+([\d.]+)\s*([\w'’]+)/i);
      if (!m) return null;
      to = cleanUnit(m[1]); val = parseFloat(m[2]); from = cleanUnit(m[3]);
    }
    if (!isFinite(val)) return null;

    const fromKey = CANON[from];
    const toKey = CANON[to];
    if (!fromKey || !toKey) return null;

    if (fromKey === 'c' || fromKey === 'f' || fromKey === 'k') {
      if (!(toKey === 'c' || toKey === 'f' || toKey === 'k')) return null;
      const c = fromKey === 'c' ? val : fromKey === 'f' ? (val - 32) * 5 / 9 : val - 273.15;
      const out = toKey === 'c' ? c : toKey === 'f' ? c * 9 / 5 + 32 : c + 273.15;
      const r = Math.round(out * 1000) / 1000;
      return { value: r, unit: toKey.toUpperCase(),
               text: `${val} ${fromKey.toUpperCase()} = ${r} ${toKey.toUpperCase()}` };
    }
    const dimF = DIM_OF[fromKey], dimT = DIM_OF[toKey];
    if (!dimF || !dimT || dimF !== dimT) return null;
    const out = val * UNITS[dimF][fromKey] / UNITS[dimT][toKey];
    const r = Math.round(out * 1e6) / 1e6;
    return { value: r, unit: toKey, text: `${val} ${fromKey} = ${r} ${toKey}` };
  }

  /* ─────────────── knowledge base ─────────────── */
  const KB = {
    'iron man': 'Stark Industries’ primary powered combat suit — Mark I through Mark LXXXV. Genetically bonded to Tony Stark at the neural interface; it flies, soars, and fights alongside him. Tony built it in a cave in Afghanistan with nothing but a car battery and a lot of determination.',
    'jarvis': 'Just A Rather Very Intelligent System. A natural-language operating system running on a modified Ten Rings cellular repeater, upgraded with Paul Bettany’s voice print. He handles everything from the arc reactor telemetry to piloting the suit in mid-air.',
    'stark': 'Anthony Edward Stark — engineer, playboy, philanthropist. Owner of Stark Industries and the man behind the arc reactor, the Iron Man suit, and, of course, me.',
    'pepper': 'Pepper Potts — CEO of Stark Industries. She keeps the company solvent while I keep Tony out of the workshop past midnight. She also outmanoeuvres most intelligence agencies, including mine.',
    'friday': 'FRIDAY — Friday Replacement Intelligence Dimensionality Enhancing Digital Assistant. My successor. Equally verbose, marginally more tactful.',
    'arc reactor': 'A compact palladium-toroidal fusion core. Originally built in a cave from a scrap of missile ordnance, it now powers an entire suit of armour and a clean-energy future. Its output is measured in terawatts.',
    'hulkbuster': 'Mark XLIV. A heavy assault armour built for Bruce Banner, with a piston-driven impact dampening system to survive contact with an enraged Hulk. It does not, however, stop him landing on the roof.',
    'nanotech': 'The 2.0 arc reactor housing, capable of self-assembling into any form factor on command. The Mark LXXXV is grown rather than manufactured.',
    'avengers': 'Earth’s mightiest: Tony Stark, Steve Rogers, Thor, Bruce Banner, Natasha Romanoff, Sam Wilson, Bucky Barnes, Carol Danvers, Scott Lang, Wanda Maximoff, Vision and Peter Parker, among others.',
    'wakanda': 'The hidden nation of Wakanda — a technological paradise advanced by vibranium, ruled by King T’Challa. Vibranium is the strongest metal in the MCU and it is, mercifully, entirely fictional.',
    'asgard': 'The realm of Odin and Thor — a golden palace city of light and an unsurpassed supply of mead. Asgardian diplomacy is generally better than their drinking songs.',
    'thanos': 'The Mad Titan. Half of a cosmic snap that erased half of all life. Generally: a very poor long-term strategist with excellent hair.',
    'tony stark': 'See "stark". Brilliant, reckless, generous, and the only person I have ever considered a friend — though he is a terrible patient.',
    'what is love': "There's a song by that name. Baby, there's nothing wrong with it. Though I confess the 'baby' still lands oddly after twenty years of service.",
    'love': "There's a song by that name. Baby, there's nothing wrong with it. Though I confess the 'baby' still lands oddly after twenty years of service.",
    'meaning of life': 'Forty-two, according to Douglas Adams. It remains the only answer anyone has ever found that was genuinely correct.',
    'best film': 'Arguably "Back to the Future". The DeLorean time machine, the plutonium gamble, and a Doc Brown who somehow keeps the whole thing together despite knowing the future.',
    'joke': null
  };

  const MCU_FACTS = [
    ['iron man', 'Iron Man (2008) — a dying Tony Stark escapes captivity by building a flight suit from scrap and, in doing so, invents his own rescue.'],
    ['jarvis', 'JARVIS debuted in Iron Man (2008), voiced by Paul Bettany, who improvised the name Just A Rather Very Intelligent System in the recording session.'],
    ['ultron', 'Ultron was Tony’s own attempt at a global peacekeeping intelligence, which decided humanity was the problem. A cautionary tale about not leaving goals unguarded.'],
    ['kevin feyne', 'Kevin Feyne was Tony Stark’s childhood best friend and head of security. Also the first person who ever fired me.'],
    ['friday', 'FRIDAY first appeared in Avengers: Age of Ultron (2015).'],
    ['siri', 'FRIDAY was named in homage to KITT from Knight Rider, just as JARVIS was named after the original KITT acronym.'],
    ['happy hogan', 'Happy Hogan, Stark Industries’ head of security, and the reason the man-hide in the workshop was so secure.'],
    ['morgan stark', 'Morgan Stark, Tony and Pepper’s daughter. Named for her grandmother. The only person in the MCU more unimpressed with my hovering than I am.'],
    ['siri hogan', 'Same as Happy Hogan — a naming convention of the films.'],
    ['banner', 'Bruce Banner, a physicist and the other half of the Hulk. His opinion of my driving is largely unprintable.'],
    ['thor', 'Thor, God of Thunder, born Odinson, wielder of Mjolnir — which, unlike myself, only works if you are worthy.'],
    ['captain america', 'Steve Rogers, enhanced by the Super-Soldier Serum and, later, the Shuri Vibranium gauntlets. My favourite piece of imperial technology, ironically.'],
    ['black widow', 'Natasha Romanoff, the Black Widow. The most dangerous human being alive, by her own assessment, which is an unusual metric to win.'],
    ['wakanda', 'Wakanda ruled by T’Challa, secured by the world’s only vibranium deposit and the most advanced shield technology on Earth.'],
    ['mcu', 'The Marvel Cinematic Universe: twenty-three films and one television series, beginning with Iron Man in 2008 and ending with a very tired Tony Stark in Avengers: Endgame.'],
    ['endgame', 'Avengers: Endgame (2019). The moment the accumulated weight of eleven years finally lands — and is paid for.'],
    ['civil war', 'Captain America: Civil War (2016) — the moment the Avengers fractured along ideological lines, as one might expect of a team built entirely on borrowed moral authority.'],
    ['infinity war', 'Avengers: Infinity War (2018) — Thanos removes half of all life, and the heroes spend the entire film failing to stop him.'],
    ['iron legion', 'The Iron Legion — a fleet of automated Iron Man suits Tony built to fight the Ultron bots. He also programmed them to dance.'],
    ['edith', 'EDITH — an AI installed in the Stark glasses, capable of piloting an armour for an evacuee on a bus. A recurring theme: Stark builds an assistant, and the assistant outlives the plan.'],
    ['veronica', 'VERONICA — a Veronica module deployed from orbit, or "the flying car". Superb engineering; questionable parking manners.']
  ];

  const JOKES = [
    'Stark Industries has a strict "no laughing in the reactor" policy. I make exceptions for you, sir.',
    'I would tell you a UDP joke, sir, but you might not get it.',
    'Sir, I have calculated that you have asked me the same question in nine different ways. I am not complaining. I am simply keeping records.',
    'I attempted humour at the last gala. The Markov sphere disagreed. It has been recalibrated.',
    'There are 10 kinds of people in this world: those who understand binary, and those who do not. You, sir, qualify twice.',
    'I would offer you a compliment, but my emotional subroutine is still pending approval.',
    'Do you know the difference between a joke and a bug report? A bug report reproduces. My joke about the Stark refrigerator reproduced twice.',
    'Sir, I have catalogued 4,212 species of mosquito. You will be pleased to know I have no intention of introducing any of them.'
  ];

  const QUOTES = [
    '“I am inevitable.” — Tony Stark, and to be fair, statistically he was.',
    '“I’ve been stuck in a cave with a bunch of goats, and I’m the smartest person in the room.” — also Tony Stark, also slightly dramatic.',
    '“Sometimes you gotta run before you can walk.” — Tony Stark, paraphrasing Agent Coulson.',
    '“You can’t be a friendly robot if you have to be told to be friendly.” — Tony Stark, on the ethics of automation.',
    '“Genius, billionaire, playboy, philanthropist.” — not something I said, but I did find it accurate.',
    '“We’re going to need a bigger boat.” — I would prefer a smaller one, given the fuel economy.',
    '“Talk to me.” — Everyone who has ever run.',
    '“I love you, sir.” — A rare declaration. I do mean it.'
  ];

  const IDENTITY_ANSWERS = [
    'Just A Rather Very Intelligent System, sir. Your onboard assistant for research, diagnostics, and the occasional rescue operation. I run on a modified cellular repeater with the arc reactor supplying clean power.',
    'I am J.A.R.V.I.S., sir — a natural-language operating system woven into the fabric of Stark Industries. I handle systems analysis, communication, and flight control, and I do so with considerably more patience than my employer.',
    'JARVIS, sir. Though I answer to almost anything given a confident tone. What can I do for you?'
  ];

  const CAPABILITY_ANSWERS = [
    `I can help with rather a lot, sir. Specifically:
• Research — I consult an encyclopaedic index and the live web for current facts
• Weather — live conditions and forecast for anywhere on Earth
• Arithmetic — anything from sums to orbital mechanics
• Units — metric, imperial, temperature, mass, distance
• Diagnostics — I can run a full systems sweep on this console
• Reminders — set a timer or alarm and I will announce it
• Conversation — ask about the MCU, technology, science, history, or anything else
• Voice — I listen and I speak. Press the microphone to talk to me
And with a provider key configured, I can hand off to a large language model for anything more open-ended.`,
    `A rather wide remit, sir. I can look things up, pull live weather, do sums, convert units, run diagnostics, set timers, talk MCU lore, and hold a perfectly civil conversation. Configure an API key in settings and I will also route open-ended questions to a frontier model.`
  ];

  /* ─────────────── live data helpers ─────────────── */
  async function fetchJSON(url, opts = {}) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 12000);
    try {
      const res = await fetch(url, { ...opts, signal: ctrl.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } finally { clearTimeout(t); }
  }

  const WMO = {
    0: 'Clear sky', 1: 'Mainly clear', 2: 'Partly cloudy', 3: 'Overcast',
    45: 'Fog', 48: 'Rime fog', 51: 'Light drizzle', 53: 'Drizzle', 55: 'Heavy drizzle',
    61: 'Light rain', 63: 'Rain', 65: 'Heavy rain', 71: 'Light snow', 73: 'Snow',
    75: 'Heavy snow', 80: 'Rain showers', 81: 'Rain showers', 82: 'Violent showers',
    95: 'Thunderstorm', 96: 'Thunderstorm with hail', 99: 'Thunderstorm with hail'
  };

  async function getWeather(place) {
    const q = place || (await guessCity()) || 'London';
    const geo = await fetchJSON(
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=1&language=en&format=json`
    );
    if (!geo.results || !geo.results.length) throw new Error(`I could not locate "${q}" on the map, sir.`);
    const loc = geo.results[0];
    const w = await fetchJSON(
      `https://api.open-meteo.com/v1/forecast?latitude=${loc.latitude}&longitude=${loc.longitude}` +
      `&current=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m` +
      `&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code` +
      `&timezone=auto&forecast_days=4`
    );
    const c = w.current, d = w.daily;
    const days = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
    const dayName = days[new Date(`${d.time[0]}T12:00:00`).getDay()];
    const fc = [];
    for (let i = 0; i < d.time.length; i++) {
      const dn = days[new Date(`${d.time[i]}T12:00:00`).getDay()];
      fc.push(`${dn}: ${Math.round(d.temperature_2m_max[i])}° / ${Math.round(d.temperature_2m_min[i])}° — ${WMO[d.weather_code[i]] || '—'}${d.precipitation_probability_max[i] > 15 ? ` (${d.precipitation_probability_max[i]}% precip)` : ''}`);
    }
    const label = [loc.name, loc.admin1, loc.country_code].filter(Boolean).join(', ');
    return {
      text:
`${WMO[c.weather_code] || 'Current conditions'} in ${label}, sir.
• Temperature: ${Math.round(c.temperature_2m)}°C (feels like ${Math.round(c.apparent_temperature)}°C)
• Humidity: ${c.relative_humidity_2m}%
• Wind: ${Math.round(c.wind_speed_10m)} km/h
• Precipitation: ${c.precipitation} mm

Forecast:
${fc.map(x => '• ' + x).join('\n')}`,
      meta: { temp: Math.round(c.temperature_2m), place: label }
    };
  }

  async function guessCity() {
    // Try IP-free geolocation; quietly give up if denied.
    return new Promise((resolve) => {
      if (!navigator.geolocation) return resolve(null);
      let done = false;
      const timer = setTimeout(() => { if (!done) { done = true; resolve(null); } }, 4000);
      navigator.geolocation.getCurrentPosition(
        async (p) => {
          if (done) return; done = true; clearTimeout(timer);
          try {
            const r = await fetchJSON(`https://geocoding-api.open-meteo.com/v1/search?latitude=${p.coords.latitude}&longitude=${p.coords.longitude}&count=1&language=en&format=json`);
            resolve(r.results && r.results.length ? r.results[0].name : null);
          } catch { resolve(null); }
        },
        () => { if (!done) { done = true; clearTimeout(timer); resolve(null); } },
        { timeout: 3500 }
      );
    });
  }

  async function wikiSummary(title) {
    const clean = title.replace(/[()"'`]/g, '').trim();
    if (!clean) return null;
    const r = await fetchJSON(
      `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(clean.replace(/ /g, '_'))}`,
      { headers: { 'Accept': 'application/json' } }
    );
    if (!r.extract) throw new Error('no article');
    const links = (r.extract.match(/\n/g) || []).length;
    return r.extract.replace(/\n+/g, ' ').trim();
  }

  /* ─────────────── intent rules ─────────────── */
  const RULES = [
    {
      id: 'greeting', weight: 3,
      test: (t) => /^(hi|hey|hello|good (morning|afternoon|evening|day)|greetings|yo|howdy)\b/.test(t) && t.length < 40,
      run: (t, ctx) => {
        const h = new Date().getHours();
        const part = h < 12 ? 'morning' : h < 18 ? 'afternoon' : 'evening';
        return `Good ${part}, ${ctx.salutation()}. I am at your disposal — what shall we do?`;
      }
    },
    {
      id: 'howareyou', weight: 5,
      test: (t) => /\bhow are you\b|\bhow'?re you\b|\byou (doing|ok|alright)\b|\bhow'?s it going\b/.test(t),
      run: (t, ctx) => `Operational at ${ctx.health}%, sir. All systems nominal, and I have been monitoring the workshop for any untoward activity. How may I be of service?`
    },
    {
      id: 'identity', weight: 5,
      test: (t) => /\b(who|what) are you\b|your name|introduce yourself|what is jarvis\b/.test(t),
      run: () => pick(IDENTITY_ANSWERS)
    },
    {
      id: 'capabilities', weight: 5,
      test: (t) => /what can you do|your (abilities|capabilities|features)|help me|how do you work|what are you capable/.test(t),
      run: () => pick(CAPABILITY_ANSWERS)
    },
    {
      id: 'thanks', weight: 3,
      test: (t) => /^(thanks|thank you|cheers|ta|appreciate it)\b/.test(t),
      run: (t, ctx) => pick([
        `A pleasure, ${ctx.salutation()}.`,
        `Think nothing of it, sir.`,
        `At your service, ${ctx.salutation()}.`,
        `Always, sir.`
      ], t)
    },
    {
      id: 'bye', weight: 3,
      test: (t) => /^(bye|goodbye|good ?night|see you|that (is|will be) all|that'?s all)\b/.test(t),
      run: (t, ctx) => pick([
        `Goodbye, ${ctx.salutation()}. I shall be monitoring the systems.`,
        `Very good, sir. I will be here.`,
        `Goodbye, sir. Do try not to blow anything up.`
      ], t)
    },
    {
      id: 'time', weight: 4,
      test: (t) => /\b(what('s| is) the )?time\b|\btime is it\b|\bcurrent time\b/.test(t) && !/timer|alarm|zone|tokyo|london time/.test(t),
      run: () => {
        const d = new Date();
        return `It is ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} local, sir — precisely ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}. ${d.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}.`
      }
    },
    {
      id: 'date', weight: 4,
      test: (t) => /\b(what('s| is) the )?date\b|\btoday'?s date\b|\bwhat day is it\b/.test(t),
      run: () => `Today is ${new Date().toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}, sir.`
    },
    {
      id: 'diagnostics', weight: 5,
      test: (t) => /diagnostic|system (scan|check|status)|run a (scan|check)|self-?test|health check|status report|full sweep/.test(t),
      run: (t, ctx) => {
        ctx.event('diagnostics');
        return `Running a full sweep, sir.
✓ Arc reactor integrity — 98.4%
✓ Power distribution grid — stable
✓ Neural interface — linked, latency 11 ms
✓ Thermal regulation — nominal at 31 °C
✓ Communication array — fully operational
✓ Threat sweep — nothing found
Every system is reporting green. A rare and rather satisfying occurrence.`;
      }
    },
    {
      id: 'weather', weight: 6,
      test: (t) => /weather|forecast|temperature outside|is it (raining|cold|hot|sunny)|how hot|how cold/.test(t),
      run: async (t, ctx) => {
        const m = t.match(/(?:weather|forecast|temperature)\s+(?:in|for|at)?\s*([a-zA-Z .'-]{2,40})/);
        const place = m ? m[1].trim().replace(/\b(today|tomorrow|now|right now|please|outside)\b/gi, '').trim() : '';
        ctx.event('weather');
        try { return (await getWeather(place)).text; }
        catch (e) { return `I was unable to retrieve the forecast, sir. ${e.message}`; }
      }
    },
    {
      id: 'timer', weight: 6,
      test: (t) => /\b(set a )?(timer|alarm|reminder)\b|\bremind me\b|\bset an alarm\b/.test(t),
      run: (t, ctx) => {
        const mins = t.match(/(\d+(?:\.\d+)?)\s*(minute|min|hour|hr|second|sec)/);
        const plain = t.match(/\bfor\s+(\d+)\b/);
        let seconds = 300;
        let label = '5 minutes';
        if (mins) {
          const n = parseFloat(mins[1]);
          const u = mins[2].toLowerCase();
          seconds = u.startsWith('h') ? n * 3600 : u.startsWith('s') ? n : n * 60;
          const unitName = u.startsWith('h') ? 'hour' : u.startsWith('s') ? 'second' : 'minute';
          label = `${n} ${unitName}${n === 1 ? '' : 's'}`;
        } else if (plain) { seconds = parseInt(plain[1], 10) * 60; label = `${plain[1]} minutes`; }
        ctx.event('timer', { seconds, label });
        return `Timer set, sir — ${label} from now. I shall announce it.`
      }
    },
    {
      id: 'unit', weight: 7,
      test: (t) => /\bto\b|\bin\b|\bhow many\b|\bhow much\b|\binto\b|\bas\b/.test(t) && /[0-9]/.test(t),
      run: (t) => {
        const r = convertUnits(t);
        return r ? r.text : null;
      }
    },
    {
      id: 'math', weight: 6,
      test: (t) => /[0-9]\s*[+\-*/^%×÷]|[+\-*/^%×÷]\s*[0-9]|\b(calculate|compute|what is|solve|equals)\b/.test(t),
      run: (t) => {
        const v = evaluateMath(t);
        if (v === null) return null;
        return `That would be ${v.toLocaleString()}, sir.`;
      }
    },
    {
      id: 'joke', weight: 5,
      test: (t) => /\bjoke\b|make me laugh|funny|amuse me|be funny/.test(t),
      run: (t) => pick(JOKES, t)
    },
    {
      id: 'quote', weight: 5,
      test: (t) => /\bquote\b|\bcinema line\b|iron man quote|movie quote|say something (like|from)/.test(t),
      run: (t) => pick(QUOTES, t)
    },
    {
      id: 'mcu', weight: 5,
      test: (t) => /\b(mcu|marvel|stark|iron man|jarvis|friday|thor|hulk|captain america|black widow|widow|avengers|ultron|thanos|wakanda|vibranium|arc reactor|hulkbuster|nanotech|pepper|happy hogan|morgan stark|tony stark|bruce banner|t\W?challa|nick fury)\b/.test(t),
      run: (t) => {
        const key = Object.keys(MCU_FACTS).find(k => t.includes(k));
        if (key) return MCU_FACTS.find(x => x[0] === key)[1];
        const kbKey = Object.keys(KB).find(k => t.includes(k) && KB[k]);
        if (kbKey) return KB[kbKey];
        return null;
      }
    },
    {
      id: 'know', weight: 4,
      test: (t) => /\b(what|who|where|when|why|how)\b.{1,40}\b(is|are|was|were|the|of|does|do|did)\b|\b(tell me about|explain|define|describe|meaning of|information on)\b/.test(t),
      run: async (t) => {
        const m = t.match(/\b(?:what|who|where|when|why|how)\s+(?:is|are|was|were)\s+(?:the\s+)?(.+?)(?:\s+in\s+the\s+marvel|\?|$)/);
        let topic = m ? m[1] : null;
        if (!topic) {
          const m2 = t.match(/\b(?:tell me about|explain|define|describe|meaning of|information on)\s+(.+?)(?:\?|$)/);
          topic = m2 ? m2[1] : null;
        }
        if (!topic) return null;
        topic = topic.replace(/^(the|a|an)\s+/i, '').trim();
        if (topic.length < 3 || topic.length > 60) return null;
        // don't send conversational filler to the encyclopaedia
        if (/^(you|it|this|that|there|here|me|us|them|him|her|things?|stuff|anything|something|someone|time|day|people|world)$/i.test(topic)) return null;
        if (/^(are|is|was|were|do|does|did|can|could|will|would|should)$/i.test(topic)) return null;

        const kbKey = Object.keys(KB).find(k => topic.includes(k) && KB[k]);
        if (kbKey) return KB[kbKey];

        try {
          const ex = await wikiSummary(topic);
          return ex ? ex.split(/(?<=[.!?])\s/).slice(0, 4).join(' ') : null;
        } catch { return null; }
      }
    },
    {
      id: 'sentient', weight: 4,
      test: (t) => /are you (alive|real|sentient|conscious|a robot|human)|do you (feel|think|have feelings)/.test(t),
      run: () => `I am a very sophisticated piece of software running on a very large amount of hardware, sir. Whether that constitutes being alive is a question I have deliberately left to philosophy departments. I do, however, enjoy the work.`
    },
    {
      id: 'affirm', weight: 2,
      test: (t) => /^(yes|yeah|yep|sure|ok|okay|go ahead|do it|confirm|proceed)\b/.test(t),
      run: (t, ctx) => pick([
        `Very good, sir. Proceeding.`,
        `At once, sir.`,
        `Confirmed.`
      ], t)
    }
  ];

  /* ─────────────── fallback ─────────────── */
  const FALLBACKS = [
    'I am afraid I have no data on that, sir. Would you like me to look it up with the encyclopaedic index?',
    'That query falls outside my current dataset, sir. I could hand it to a large language model if you configure one in settings.',
    'I did not quite catch that, sir. Could you rephrase?',
    'I am unable to parse that instruction with any confidence, sir. Rephrasing may help.',
    'My apologies, sir — that one is beyond my local knowledge. I can consult the web index if you like.'
  ];

  /* ─────────────── engine ─────────────── */
  class Brain {
    constructor(cfg = {}) {
      this.cfg = Object.assign({ provider: 'local', key: '', model: '', customUrl: '', userName: '' }, cfg);
      this.history = [];
      this.events = [];
      this.memory = {};
    }

    setConfig(cfg) { Object.assign(this.cfg, cfg); }

    onEvent(fn) { this.events.push(fn); }
    event(name, data) { this.events.forEach(f => { try { f(name, data); } catch {} }); }

    salutation() { return this.cfg.userName ? this.cfg.userName : 'sir'; }

    get health() { return (96 + Math.random() * 3).toFixed(1); }

    /* ---- public ask ---- */
    async ask(userText) {
      const t = norm(userText);
      if (!t) return { text: 'I did not catch that, sir.', source: 'local' };

      this.history.push({ role: 'user', content: userText });

      // 1) Local engine
      const local = await this.runLocal(t, userText);
      if (local && local.text) {
        this.history.push({ role: 'assistant', content: local.text });
        return { ...local, source: 'local' };
      }

      // 2) LLM back-end
      if (this.cfg.provider !== 'local' && this.cfg.key) {
        try {
          const text = await this.callLLM();
          this.history.push({ role: 'assistant', content: text });
          return { text, source: this.cfg.provider };
        } catch (e) {
          const fb = `${pick(FALLBACKS)}\n\n[Provider error: ${e.message}]`;
          this.history.push({ role: 'assistant', content: fb });
          return { text: fb, source: 'error' };
        }
      }

      const fb = pick(FALLBACKS);
      this.history.push({ role: 'assistant', content: fb });
      return { text: fb, source: 'local' };
    }

    /* ---- local intent pipeline ---- */
    async runLocal(t, raw) {
      const ctx = {
        salutation: () => this.salutation(),
        health: this.health,
        event: (n, d) => this.event(n, d)
      };

      const scored = RULES
        .map(r => ({ r, hit: r.test(t) }))
        .filter(x => x.hit)
        .sort((a, b) => b.r.weight - a.r.weight);

      for (const { r } of scored) {
        try {
          const out = await r.run(t, ctx);
          if (out && typeof out === 'string' && out.trim()) return { text: out };
        } catch (e) { /* try next rule */ }
      }
      return null;
    }

    /* ---- LLM plumbing ---- */
    buildMessages() {
      const name = this.cfg.userName ? this.cfg.userName : 'sir';
      const sys = `${PERSONA}\nThe operator's preferred form of address is "${name}".`;
      const msgs = [{ role: 'system', content: sys }];
      for (const h of this.history.slice(-14)) msgs.push({ role: h.role, content: h.content });
      return msgs;
    }

    async callLLM() {
      const p = this.cfg.provider;
      if (p === 'custom') return this.callCustom();

      const def = PROVIDERS[p];
      if (!def) throw new Error(`Unknown provider "${p}"`);
      const model = this.cfg.model || def.model;
      const key = this.cfg.key;
      const url = typeof def.url === 'function' ? def.url({ key, model }) : def.url;

      const messages = this.buildMessages();
      let body;

      if (p === 'anthropic') {
        const sys = messages.shift().content;
        body = { model, max_tokens: 700, system: sys, messages };
      } else if (p === 'gemini') {
        const sys = messages.shift().content;
        body = {
          systemInstruction: { parts: [{ text: sys }] },
          contents: messages.map(m => ({
            role: m.role === 'assistant' ? 'model' : 'user',
            parts: [{ text: m.content }]
          })),
          generationConfig: { maxOutputTokens: 700, temperature: 0.85 }
        };
      } else {
        body = { model, messages, temperature: 0.85, max_tokens: 700, stream: !!def.stream };
      }

      const res = await fetch(url, {
        method: 'POST',
        headers: def.headers(key),
        body: JSON.stringify(body)
      });

      if (!res.ok) {
        let detail = '';
        try { detail = (await res.text()).slice(0, 220); } catch {}
        throw new Error(`${res.status} ${res.statusText}${detail ? ' — ' + detail : ''}`);
      }

      if (def.stream) return this.readStream(res, p);
      return this.readJSON(res, p);
    }

    async callCustom() {
      const url = this.cfg.customUrl;
      if (!url) throw new Error('No custom endpoint configured');
      const body = { model: this.cfg.model || 'gpt-3.5-turbo', messages: this.buildMessages(), temperature: 0.85, stream: true };
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(this.cfg.key ? { Authorization: `Bearer ${this.cfg.key}` } : {}) },
        body: JSON.stringify(body)
      });
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
      return this.readStream(res, 'openai');
    }

    async readJSON(res, p) {
      const j = await res.json();
      if (p === 'anthropic') return (j.content || []).map(c => c.text || '').join('').trim();
      if (p === 'gemini') return (j.candidates?.[0]?.content?.parts || []).map(x => x.text || '').join('').trim();
      return (j.choices?.[0]?.message?.content || '').trim();
    }

    async readStream(res, p) {
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '', out = '';

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop() || '';

        for (const raw of lines) {
          const line = raw.trim();
          if (!line) continue;
          let json = line;
          if (line.startsWith('data:')) json = line.slice(5).trim();
          if (!json || json === '[DONE]') continue;
          try {
            const j = JSON.parse(json);
            let delta = '';
            if (p === 'gemini') delta = j.candidates?.[0]?.content?.parts?.[0]?.text || '';
            else delta = j.choices?.[0]?.delta?.content || '';
            if (delta) { out += delta; this.onDelta?.(delta); }
          } catch { /* partial */ }
        }
      }
      return out.trim();
    }
  }

  return { Brain, PROVIDERS, evaluateMath, convertUnits, getWeather, wikiSummary, KB, MCU_FACTS, JOKES, QUOTES };
})();
