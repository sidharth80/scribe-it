# Scribe It v3 — demo video script (2–3 min)

**Setup before recording:** load unpacked (see README), API key saved in options,
open a long article tab, popup ready. Have a second tab with the GitHub repo.

1. **Hook (15s)** — "Scribe It v1 cleaned articles, v2 added an AI brief.
   v3 is agentic: I give it a goal, it reasons and uses tools in a loop."
2. **Goal (20s)** — Click icon, type/pick: *"Summarise the current page in 5
   bullets, calculate the reading time at 200 words per minute, and save it
   as a note."* Click **Run agent**.
3. **Reasoning chain (60s)** — Narrate each step as it appears: LLM call →
   reasoning → `extract_page_text` → result → LLM again with full history →
   `calculate` → `save_note` → final answer. Point out the history counter
   growing on each LLM call.
4. **Memory (30s)** — Run a second goal: *"Search my saved notes for this
   topic — what did I just save?"* Show `search_saved_notes` finding it.
5. **Error recovery (optional, 20s)** — Show `logs/sample-conversation.md`
   or mention: tool errors (e.g. division by zero) are fed back and the
   agent retries — covered by tests.
6. **Close (15s)** — Show repo: `agent.js` loop, 4 tool schemas, tests
   passing (`node --test tests/agent.test.mjs` → 8/8). "Link in description."

**Submission checklist**
- [ ] Push `scribe-it-v3/` contents to GitHub (new repo or v2 repo update) — *needs your go-ahead*
- [ ] Record + upload YouTube video (unlisted is fine if brief allows), paste link in submission
- [ ] Submit GitHub + YouTube links on Axiom before Sat 26 Dec 07:00
- [ ] Optional: replace mocked log with a real run's log in `logs/`
