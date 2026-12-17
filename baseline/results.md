# Scribe It v2 — baseline results

Run at: 2026-12-17T06:55:50.425Z · Tasks: 10 · Models: gemini-3.8-flash, gemini-3.5-flash-lite

Success = schema-valid brief after at most one validation-feedback retry.
Transport retries: HTTP 429/503 retried up to twice with 5s/15s backoff inside
`ai.js`, counted separately from validation retries; latency and TTFT include
any backoff wait. Requests pin `thinkingLevel: "low"` (see README).
Cost is estimated from list prices in `ai.js` config. Run on a paid-tier key
(17 Dec 2026; see README Model notes for the free-tier quota findings).
Run via the local baseline harness against the live Gemini API (sequential calls;
latency includes a small per-call harness overhead of tens of milliseconds).

## Summary by model

| Model | Tasks | Success rate | Valid JSON first try | Validation retries | Transport retries | Avg latency | Avg TTFT | Tokens in | Tokens out | Total cost | Avg cost/task |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Gemini 3.8 Flash (`gemini-3.8-flash`) | 10 | 10/10 (100%) | 10/10 (100%) | 0 | 0 | 3,260 ms | 2,023 ms | 5,771 | 2,167 | $0.0125 | $0.0012 |
| Gemini 3.5 Flash-Lite (`gemini-3.5-flash-lite`) | 10 | 10/10 (100%) | 10/10 (100%) | 0 | 0 | 1,489 ms | 913 ms | 5,771 | 2,084 | $0.0069 | $0.0007 |

## Per-task detail

| Task | Model | Success | Valid 1st try | Retried | Transport retries | Fence stripped | Latency | TTFT | Tokens in/out | Cost | Error |
|---|---|---|---|---|---|---|---|---|---|---|---|
| tech-agent-harnesses | gemini-3.8-flash | ✓ | ✓ | no | 0 | no | 3,692 ms | 3,296 ms | 585 / 205 | $0.0012 | — |
| science-ocean-heat | gemini-3.8-flash | ✓ | ✓ | no | 0 | no | 3,238 ms | 1,584 ms | 559 / 250 | $0.0014 | — |
| business-subscription-fatigue | gemini-3.8-flash | ✓ | ✓ | no | 0 | no | 3,055 ms | 1,933 ms | 566 / 200 | $0.0012 | — |
| history-printing-press | gemini-3.8-flash | ✓ | ✓ | no | 0 | no | 3,436 ms | 1,647 ms | 570 / 218 | $0.0012 | — |
| sport-marathon-science | gemini-3.8-flash | ✓ | ✓ | no | 0 | no | 3,239 ms | 1,622 ms | 593 / 220 | $0.0013 | — |
| culture-street-food | gemini-3.8-flash | ✓ | ✓ | no | 0 | no | 3,029 ms | 1,826 ms | 578 / 189 | $0.0011 | — |
| health-sleep | gemini-3.8-flash | ✓ | ✓ | no | 0 | no | 2,961 ms | 1,650 ms | 586 / 214 | $0.0012 | — |
| finance-index-funds | gemini-3.8-flash | ✓ | ✓ | no | 0 | no | 3,320 ms | 2,001 ms | 564 / 197 | $0.0012 | — |
| environment-urban-trees | gemini-3.8-flash | ✓ | ✓ | no | 0 | no | 3,405 ms | 2,729 ms | 577 / 220 | $0.0013 | — |
| education-spaced-repetition | gemini-3.8-flash | ✓ | ✓ | no | 0 | no | 3,226 ms | 1,938 ms | 593 / 254 | $0.0014 | — |
| tech-agent-harnesses | gemini-3.5-flash-lite | ✓ | ✓ | no | 0 | no | 1,529 ms | 956 ms | 585 / 213 | $0.0007 | — |
| science-ocean-heat | gemini-3.5-flash-lite | ✓ | ✓ | no | 0 | no | 1,429 ms | 785 ms | 559 / 252 | $0.0008 | — |
| business-subscription-fatigue | gemini-3.5-flash-lite | ✓ | ✓ | no | 0 | no | 1,516 ms | 940 ms | 566 / 178 | $0.0006 | — |
| history-printing-press | gemini-3.5-flash-lite | ✓ | ✓ | no | 0 | no | 1,436 ms | 830 ms | 570 / 223 | $0.0007 | — |
| sport-marathon-science | gemini-3.5-flash-lite | ✓ | ✓ | no | 0 | no | 1,522 ms | 1,070 ms | 593 / 187 | $0.0006 | — |
| culture-street-food | gemini-3.5-flash-lite | ✓ | ✓ | no | 0 | no | 1,327 ms | 815 ms | 578 / 178 | $0.0006 | — |
| health-sleep | gemini-3.5-flash-lite | ✓ | ✓ | no | 0 | no | 1,398 ms | 935 ms | 586 / 204 | $0.0007 | — |
| finance-index-funds | gemini-3.5-flash-lite | ✓ | ✓ | no | 0 | no | 1,611 ms | 877 ms | 564 / 221 | $0.0007 | — |
| environment-urban-trees | gemini-3.5-flash-lite | ✓ | ✓ | no | 0 | no | 1,495 ms | 893 ms | 577 / 212 | $0.0007 | — |
| education-spaced-repetition | gemini-3.5-flash-lite | ✓ | ✓ | no | 0 | no | 1,624 ms | 1,024 ms | 593 / 216 | $0.0007 | — |
