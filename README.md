# Scribe It v2 — AI briefs with streaming, schema validation, and a retry loop

**EAG V4 (Engineering Agents Program), Session 2 assignment.**
Session 1 built Scribe It: one click turns a cluttered web article into a clean,
beautifully typeset reading page, with a queue and Kindle-friendly PDF export.
Session 2 extends it with an LLM: the reader can now generate an **AI brief** of
the article — streamed live from Gemini, returned as JSON against a schema,
validated in our own code, and retried once with the validation errors fed back
if the first reply doesn't conform. A baseline harness runs a 10-task set on
two models and records success, valid-JSON rate, latency, and cost.

## What changed vs v1

| Area | v1 | v2 |
|---|---|---|
| Reader | Clean article, queue, PDF | + AI brief panel: model picker, live-streaming raw JSON, validated brief card, run metrics (TTFT, latency, tokens, est. cost, valid-first-try / recovered-after-retry badge) |
| AI layer | — | `ai.js`: Gemini streaming client (SSE), prompt builder, hand-rolled schema validator, one error-fed validation retry, transport retry on 429/503, cost estimation |
| Settings | — | Options page: paste Gemini API key (stored only in `chrome.storage.local`), choose default model, test connection |
| Popup | Preview / queue | + "AI settings" link |
| Manifest | v1.0.0 | v2.0.0, `options_page`, host permission for `generativelanguage.googleapis.com` |
| Evaluation | — | `baseline/`: 10-task set run on two models with a results table; `tests/`: 22 unit tests, no dependencies |

Everything from v1 (extractor, queue, print/PDF) is unchanged.

## Architecture

No build step, no dependencies, vanilla JS throughout — same as v1.

```
scribe-it/                   ← repo root = the unpacked extension folder
├── manifest.json            Manifest V3, v2.0.0
├── ai.js                    ★ the Session 2 core (see below)
├── options.html/.js/.css    API key + default model + test connection
├── reader.html/.js/.css     clean reader + AI brief panel
├── popup.html/.js/.css      toolbar popup (+ AI settings link)
├── extractor.js             v1 article extraction (unchanged)
├── storage.js               v1 queue/prefs storage (unchanged)
├── queue.* / printall.*     v1 queue + Kindle PDF (unchanged)
├── icons/
├── baseline/
│   ├── tasks.json           10 article tasks across domains
│   ├── run-baseline.mjs     runs both models, writes results table
│   └── results.md/.json     real baseline output (after a real run)
└── tests/
    └── ai.test.mjs          node:test suite for ai.js
```

`ai.js` is deliberately shared: a UMD-style export guard lets the same file run
in extension pages (`window.ScribeAI`) and in Node (`require(...)`) for the
baseline harness and tests. What the baseline measures is exactly what ships.

### Models and prices

One config object in `ai.js` (`AI_CONFIG`) holds model IDs and prices — change
them there only. Prices checked against Google's pricing page on 17 Dec 2026
(introductory rates through 31 Dec 2026; the submitted baseline ran on a
paid-tier key, so the estimate approximates actual billed cost):

| Model | Input / 1M tokens | Output / 1M tokens |
|---|---|---|
| `gemini-3.8-flash` | $0.75 | $3.75 |
| `gemini-3.5-flash-lite` | $0.30 | $2.50 |

One Gemini API key covers both models. **Flash-Lite is the default**
(`AI_CONFIG.defaultModelId`): in the first baseline run it was faster and
more reliable than Flash for this task, so it's what the reader and options
page preselect. Flash remains selectable per article.

### Model notes

Two real baseline runs on 17 Dec 2026 with a free-tier key showed the
operational limits of `gemini-3.8-flash` for this latency-sensitive task:
the first run was 6/10, with all 4 failures HTTP 503 "high demand" and
successes taking 8–143 s at the default thinking level `medium`
(TTFT ≈ total latency); after pinning `thinkingLevel: "low"` and adding
transport retry, the rerun exhausted the free-tier daily quota
(20 requests/day — HTTP 429 with a ~1 h 14 m retry delay), with further
503s and 180 s read timeouts, finishing 4/10. Every completed 3.8 reply
in both runs was valid JSON first try — the model was fine, the free-tier
capacity was not. The submitted baseline therefore ran on a paid-tier
key (17 Dec 2026), which removed the quota ceiling — and the demand
problem went with it: 3.8 Flash completed 10/10 with zero transport
retries and avg latency collapsed from minutes to ~3.3 s (with
`thinkingLevel: "low"` pinned). Flash-Lite, 10/10 valid-first-try in
every run, stays the default on speed and cost (see Results).

## The brief schema

The model is asked to return **only** a JSON object of exactly this shape:

```json
{
  "tldr": "string, at most 280 characters",
  "keyPoints": ["3 to 5 strings"],
  "topics": ["1 to 5 short strings"],
  "difficulty": "beginner | intermediate | advanced",
  "readingMinutes": "number > 0",
  "sentiment": "positive | neutral | negative | mixed"
}
```

Article text sent to the model is truncated to 12,000 characters (~3,000 words)
— plenty for a brief, and it bounds cost and latency.

## Validation + retry flow

```
article ──► prompt (schema spelled out, "JSON only, no fences")
        ──► POST :streamGenerateContent?alt=sse   (x-goog-api-key header)
        ──► SSE chunks parsed incrementally ──► onToken ──► UI shows raw JSON arriving
        ──► strip markdown fence if present (recorded, not fatal)
        ──► JSON.parse ──► validateBrief()  (hand-rolled, no schema library)
              ├─ valid ──► render brief card + metrics
              └─ invalid ──► ONE retry: prompt = original + invalid output
                             + the exact validation errors, "corrected JSON only"
                             ├─ valid ──► card + "recovered after 1 retry" badge
                             └─ invalid ──► clean failure state listing remaining errors
```

Design decisions worth noting:

- **Our validator is the gate.** We deliberately do *not* use Gemini's
  `responseSchema`/structured-output mode, and don't set `responseMimeType`.
  The assignment is to demonstrate schema validation and a feedback retry in
  our own code; plain-text streaming also keeps the raw model output visible
  in the UI, fences and all.
- **Error messages serve two audiences.** Each validation error names the
  field, what was expected, and what was received — readable in the UI, and
  directly actionable when fed back to the model in the retry prompt.
- **Fences are tolerated, not retried.** If the model wraps valid JSON in
  ```` ```json ```` fences, we strip them and record that it happened (the
  baseline reports the rate) rather than burning the one retry on formatting.
- **Validation failures never throw.** `generateBrief()` returns a result
  object (`ok`, `validFirstTry`, `retried`, `transportRetries`, `errors`,
  usage, latency, TTFT, cost). Only network/HTTP problems throw, with a
  human-readable message.
- **Two retries, kept separate.** The validation retry above is exactly
  one, with errors fed back. Independently, transient HTTP 429/503
  ("high demand") responses are retried up to twice with 5s/15s backoff
  inside `streamGemini()` and counted as `transportRetries` — a transport
  retry never consumes the validation retry. Latency and TTFT include any
  backoff wait, so the numbers stay honest about what the user waited.
  Non-transient errors (400/401/403) fail immediately.
- **Thinking level pinned to `low`.** Brief generation is
  latency-sensitive structured extraction, not deep reasoning. Gemini Flash models
  default to thinking level `medium`, which in the first baseline run
  (on 3.8 Flash) made successes take 8–143 s with TTFT ≈ total latency
  (the model thinks, then emits). Requests therefore set
  `generationConfig.thinkingConfig.thinkingLevel: "low"` alongside
  `temperature: 0.2`.
- **The key never travels in a URL.** It's sent as the `x-goog-api-key`
  header, stored only in `chrome.storage.local` (not synced), and never
  logged or committed.

## Install (unpacked)

1. Open `chrome://extensions`, enable **Developer mode**.
2. **Load unpacked** → select this repository's root folder (the one containing `manifest.json`).
3. Click the Scribe It icon → **AI settings** → paste a Gemini API key
   from [aistudio.google.com/apikey](https://aistudio.google.com/apikey) →
   **Test connection** → **Save**.
4. Open any article → Scribe It icon → **Clean & preview this article** →
   **Generate AI brief**. Watch the raw JSON stream in, then the validated
   card and metrics line.

## Baseline: two models, ten tasks

`baseline/tasks.json` holds 10 short articles (technology, science, business,
history, sport, culture, health, finance, environment, education), all written
for this assignment. The harness runs each task on both models sequentially
through the same `generateBrief()` the extension uses, and records per run:
success (valid brief after ≤ 1 validation retry), valid-JSON first try,
validation retries, transport retries (429/503 backoff, counted separately),
latency, time-to-first-token, tokens in/out, and estimated cost.

```bash
# Verify the harness end-to-end with canned replies (no key needed).
# Writes baseline/results.mock.md / .json, clearly labelled MOCK.
node baseline/run-baseline.mjs --mock

# Real baseline (key read from the environment only, never printed):
GEMINI_API_KEY=<your-key> node baseline/run-baseline.mjs
# Writes baseline/results.md / .json
```

### Results

Run 17 Dec 2026 on a paid-tier Gemini API key (see Model notes for why),
10 tasks × 2 models, sequential. Full per-task detail in
`baseline/results.md`; raw rows in `baseline/results.json`. Cost is
estimated from list prices in `ai.js` config.

| Model | Tasks | Success rate | Valid JSON first try | Validation retries | Transport retries | Avg latency | Avg TTFT | Tokens in | Tokens out | Total cost | Avg cost/task |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Gemini 3.8 Flash (`gemini-3.8-flash`) | 10 | 10/10 (100%) | 10/10 (100%) | 0 | 0 | 3,260 ms | 2,023 ms | 5,771 | 2,167 | $0.0125 | $0.0012 |
| Gemini 3.5 Flash-Lite (`gemini-3.5-flash-lite`) | 10 | 10/10 (100%) | 10/10 (100%) | 0 | 0 | 1,489 ms | 913 ms | 5,771 | 2,084 | $0.0069 | $0.0007 |

**Takeaway:** both models were perfect on the schema contract — every
reply valid JSON first try, no validation or transport retries needed.
Flash-Lite was ~2.2× faster at roughly half the cost, so it is the
extension default; Flash remains selectable in AI settings.

## Tests

```bash
node --test "tests/*.test.mjs"
```

22 tests, no dependencies: validator rules (missing fields, enums, array
bounds, length limits, extra fields), fence stripping, SSE parsing under
worst-case chunk splits, the validation retry loop (invalid→valid,
invalid→invalid, valid-first-try makes exactly one call), transport retry
(503/429→valid, 503×3 fails after two retries, 403 never retried, backoff
included in latency/TTFT, transport retry doesn't consume the validation
retry), request config (`thinkingLevel: "low"`, default model), HTTP error
handling, and cost maths.
A fake fetch returns canned Gemini-style SSE, so everything runs offline.

## Demo script outline (60–90 seconds)

1. **(0:00)** A cluttered article page — ads, popups, cookie banner.
   "This is what reading on the web looks like."
2. **(0:10)** Click Scribe It → clean reader. "Session 1: one click, a
   beautifully typeset page, queue and Kindle PDF."
3. **(0:25)** Click **Generate AI brief**. Raw JSON streams in token by
   token. "Session 2: the article goes to Gemini Flash, streamed. The model
   must return JSON against a schema — TL;DR, key points, topics, difficulty,
   reading time, sentiment."
4. **(0:45)** The validated card renders with the metrics line. "Our own
   validator checks every field. If it fails, we retry once, feeding the
   exact validation errors back to the model. Here: valid first try,
   first token in X, total Y, cost a fraction of a cent."
5. **(1:05)** Switch model to Flash-Lite, regenerate. "Same contract,
   cheaper model — which is why we measured both."
6. **(1:15)** Show the baseline results table. "Ten tasks, two models:
   success rate, valid-JSON rate, latency, cost. The harness runs the exact
   code that ships in the extension."
