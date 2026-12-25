# Scribe It v3 — Agentic plugin

**EAG V4 (Engineering Agents Program), Session 3 assignment.**
Session 1 built Scribe It (clean reader + queue + Kindle PDF). Session 2 added a
streaming, schema-validated Gemini AI brief. **Session 3 makes it agentic:** you
give Scribe It a *goal*, and an LLM works in a loop — reasoning, calling tools,
observing results, calling the LLM again with the full history — until it can
answer. Every step is shown in the UI.

> Note: this v3 folder is a fresh, self-contained build of the agentic layer
> preserving Scribe It's identity (name, purpose, Gemini, options-stored key).
> To ship it as an update to the v2 repo, drop `agent.js`, the new
> `popup.*`/`options.*` and the manifest changes into that repo.

## How the agent loop works

```
Goal ─▶ LLM (system prompt + tool schemas + FULL history)
          │  replies with one JSON object:
          │    {"type":"tool_call","reasoning":"…","tool":"…","args":{…}}
          │    {"type":"answer","reasoning":"…","answer":"…"}
          ▼
        run tool ─▶ append tool result to history ─▶ LLM again …
          (max 6 iterations; parse/tool errors are fed back for self-repair)
```

- **LLM called multiple times in a loop, full history resent every call**
  (`agent.js: runAgent`; a test asserts history grows 1→3→5→7 messages).
- **UI shows the reasoning chain**: each LLM call, the model's `reasoning`,
  every tool call with its arguments, and every tool result, rendered live in
  the popup (`popup.js: renderStep`).
- **Robust parsing**: fenced/embedded JSON tolerated; unparseable replies and
  tool errors are returned to the model with a helpful message so it can retry.
- Model: `gemini-3.5-flash-lite` by default (changeable in options); API key
  stored only in `chrome.storage.local`, set on the options page.

## Tools (4 custom tools)

| Tool | What it does | Example goal that triggers it |
|---|---|---|
| `extract_page_text` | Readable text of current tab (or a given URL), capped/truncated flag | "Summarise this page" |
| `calculate` | Safe arithmetic evaluator (no `eval`): `+ - * / % ( )` | "…and reading time at 200 wpm" → `1300 / 200` |
| `search_saved_notes` | Keyword search over saved notes in `chrome.storage.local` | "What have I saved about interest rates?" |
| `save_note` | Save a summary/note with title + tags for later search | "Save that summary as a note" |

Each tool has a clear name, a described JSON schema (in `TOOL_SCHEMAS`, sent to
the model in the system prompt), and helpful errors — e.g. division by zero,
bad URL, empty query — which the loop feeds back so the agent recovers
(demonstrated in tests).

## Try it

1. `chrome://extensions` → enable **Developer mode** → **Load unpacked** →
   select this `scribe-it-v3/` folder.
2. Click the Scribe It icon → **AI settings** → paste your Gemini API key → Save.
3. Open any article, click the icon, pick an example goal (or type your own),
   **Run agent**, and watch the reasoning/tool steps appear.

Example goals:
- "Summarise the current page in 5 bullets and save it as a note with tags."
- "Extract the current page and calculate reading time at 200 words per minute."
- "Search my saved notes for 'reading' and tell me what you find."

## Tests & logs

```bash
node --test tests/agent.test.mjs   # 8 tests: parser, calculator, tools, loop (mocked fetch)
node scripts/mock-run.mjs          # mocked end-to-end run → logs/sample-conversation.md
```

`logs/sample-conversation.md` is a **mocked-LLM** run (scripted replies, real
loop + tools), clearly labelled. Replace/augment with a real run's log for
submission if required.

## Files

```
manifest.json   MV3, v3.0.0
agent.js        ★ agent loop, tool schemas + implementations, parser (shared popup/Node)
popup.html/.js/.css   goal input + live reasoning/tool timeline + answer
options.html/.js      Gemini API key + model
tests/agent.test.mjs  node:test suite (mocked fetch, no dependencies)
scripts/mock-run.mjs  generates logs/sample-conversation.md
logs/                 sample conversation log (mocked, labelled)
DEMO_SCRIPT.md        2–3 minute YouTube demo script
```
