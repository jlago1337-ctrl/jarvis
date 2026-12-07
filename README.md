# J.A.R.V.I.S. — Just A Rather Very Intelligent System

A talk-to JARVIS assistant styled after the Iron Man HUD. Voice in, voice out, with a
conversational engine that works offline out of the box.

![jarvis](https://img.shields.io/badge/palette-05080C%20%C2%B7%20%230A1219%20%C2%B7%20%232A6F82%20%C2%B7%20%233FD8F0-3FD8F0)

---

## Run it

No build step, no dependencies, no server required.

```
open index.html
```

For **voice input** you need `https://` or `localhost` (browsers block the microphone on
`file://`). Any static server works:

```powershell
python -m http.server 8000     # then open http://localhost:8000
# or
npx serve .
```

---

## Talking to it

| Action | How |
|---|---|
| Speak | Click the **microphone** in the conversation panel, or **hold** the mic button on the input bar |
| Type | Type in the input bar and press Enter |
| Quick prompts | Click any chip under the conversation panel |
| Change voice | Settings (gear icon) → or pick a voice from the right-hand **Voice Output** panel |

JARVIS replies in a British male voice when one is available, and always shows the
transcript.

---

## What it can do

**Offline, with no API key (the default):**

- **Live weather** — real conditions and a 4-day forecast via Open-Meteo (no key required)
- **Research** — encyclopaedic summaries via Wikipedia
- **Arithmetic** — a real expression parser (`128 * 47 + 19`, `15 percent of 340`, `2^10`)
- **Units** — length, mass and temperature, forward and reverse (`5 miles to km`,
  `how many kilometers is 5 miles`)
- **Time and date**
- **System diagnostics** — triggers a live sweep of the panel readouts
- **Timers** — `set a timer for 5 minutes`; JARVIS announces it when it expires
- **MCU lore** — characters, artefacts and film facts
- **Conversation** — a JARVIS personality that remembers your name

**With a provider key (optional):** open Settings, pick OpenAI, Anthropic, Gemini, Groq,
OpenRouter, or any custom OpenAI-compatible endpoint, and paste a key. Open-ended
questions are then streamed from that model with a JARVIS persona layered on top.

Keys are stored in `localStorage` on your device and sent directly to the provider.
Leaving the key blank keeps you fully offline.

---

## Files

```
index.html        structure
styles.css        HUD styling — palette, 56px grid, panels, animations
jarvis-brain.js   conversational engine: intents, knowledge, math, units, live APIs, LLM
app.js            UI controller: reactor canvas, clock, telemetry, voice I/O, settings
deploy.ps1        one-command GitHub Pages deploy (device-flow auth → repo → push → Pages)
```

---

## Deploy

The site is static, uses only relative asset paths, and needs no build step — so it drops
onto any host as-is.

### GitHub Pages (automated)

```powershell
./deploy.ps1
```

The script requests a GitHub device code, then creates the repository, pushes `main`,
enables Pages with a workflow build, and prints the live URL. The credential is cached
in Windows Credential Manager, so later deploys are just:

```powershell
git push
```

### Other hosts

| Host | Command | Config in repo |
|---|---|---|
| Netlify | `netlify deploy --prod --dir .` | `netlify.toml` |
| Vercel | `vercel --prod` | `vercel.json` |
| Cloudflare Pages | `wrangler pages deploy .` | `wrangler.toml` |
| GitHub Pages | Actions workflow on push | `.github/workflows/pages.yml` |

`_headers` supplies cache and security rules for Netlify and Cloudflare Pages. The
Content-Security-Policy whitelists the live-data and LLM endpoints — if you add a custom
provider, append its origin to `connect-src`.

---

## Design notes

The visual language was reconstructed from the supplied reference by analysing its
actual pixel data — palette, panel geometry, and the 56px grid rhythm:

| Token | Value | Use |
|---|---|---|
| `--bg` | `#05080C` | page canvas |
| `--field` | `#0A1219` | panel field |
| `--edge` | `#1D3A48` | hairlines |
| `--steel` | `#2A6F82` | borders, grid, structural linework |
| `--cyan` | `#3FD8F0` | glow, live data, accents |

The reactor is drawn on a `<canvas>`: counter-rotating arc groups, a 120-tick instrument
ring, a radial sweep, and a near-white core that pulses with the microphone level.

### Browser support

- Chrome / Edge — full experience (voice in and out)
- Firefox / Safari — text chat and voice output; the browser's speech recognition support varies
- Voice **input** requires a secure context (`https://` or `localhost`); voice **output**
  works everywhere
