/*
 * Scribe It v2 — baseline harness (EAG V4 Session 2).
 *
 * Runs the 10 tasks in tasks.json on BOTH configured models, sequentially,
 * through the exact same generateBrief() the extension uses, and records
 * per run: success (valid brief after <= 1 validation retry), valid-JSON
 * first try, retried, transportRetries (429/503 backoff retries inside
 * ai.js, counted separately), latency, time-to-first-token, tokens
 * in/out, estimated cost.
 *
 * Usage (from the scribe-it-v2 folder):
 *   node baseline/run-baseline.mjs --mock      # no key needed, canned replies
 *   GEMINI_API_KEY=... node baseline/run-baseline.mjs   # real run
 *
 * Mock mode writes results.mock.json / results.mock.md, clearly labelled
 * MOCK, so mock numbers can never be mistaken for a real baseline.
 * Real mode writes results.json / results.md.
 * The API key is read from the environment only and never printed.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ScribeAI = require('../ai.js');

const HERE = dirname(fileURLToPath(import.meta.url));
const MOCK = process.argv.includes('--mock');

/* ------------------------------------------------------------------ *
 * Mock fetch: canned Gemini-style SSE replies, chosen per task so the
 * pipeline's interesting paths are all exercised without a key:
 *   - most tasks: valid JSON first try
 *   - one task:   invalid first reply (bad enum + too few key points)
 *                 that recovers on the validation-feedback retry
 *   - one task:   valid JSON wrapped in a markdown fence
 * Usage numbers are derived from prompt/reply length so costs look
 * plausible — but they are fabricated, hence the MOCK labelling.
 * ------------------------------------------------------------------ */
function mockBrief(task) {
  return {
    tldr: 'Mock brief for "' + task.title + '" — canned reply, not a real model output.',
    keyPoints: ['Mock key point one.', 'Mock key point two.', 'Mock key point three.'],
    topics: [task.domain, 'mock'],
    difficulty: 'intermediate',
    readingMinutes: 2,
    sentiment: 'neutral'
  };
}

function makeMockFetch(task) {
  let call = 0;
  return async (url, options) => {
    call += 1;
    const prompt = JSON.parse(options.body).contents[0].parts[0].text;
    const isRetry = prompt.includes('Validation errors:');
    let reply;
    if (task.id === 'sport-marathon-science' && !isRetry) {
      // Deliberately invalid: wrong enum value + only 2 key points.
      reply = JSON.stringify({
        ...mockBrief(task),
        difficulty: 'expert',
        keyPoints: ['Only one.', 'Only two.']
      });
    } else if (task.id === 'culture-street-food') {
      // Valid, but fence-wrapped despite instructions.
      reply = '```json\n' + JSON.stringify(mockBrief(task)) + '\n```';
    } else {
      reply = JSON.stringify(mockBrief(task));
    }
    const promptTokens = Math.round(prompt.length / 4);
    const outputTokens = Math.round(reply.length / 4);
    // Stream the reply in small SSE chunks, like the real API.
    const pieces = [];
    for (let i = 0; i < reply.length; i += 40) pieces.push(reply.slice(i, i + 40));
    const events = pieces.map((piece, i) => {
      const event = { candidates: [{ content: { parts: [{ text: piece }] } }] };
      if (i === pieces.length - 1) {
        event.usageMetadata = {
          promptTokenCount: promptTokens,
          candidatesTokenCount: outputTokens,
          totalTokenCount: promptTokens + outputTokens
        };
      }
      return 'data: ' + JSON.stringify(event) + '\r\n\r\n';
    });
    const bytes = new TextEncoder().encode(events.join(''));
    let offset = 0;
    return {
      ok: true,
      status: 200,
      body: {
        getReader() {
          return {
            async read() {
              if (offset >= bytes.length) return { done: true, value: undefined };
              // Small artificial delay so latency/TTFT are non-zero.
              await new Promise((r) => setTimeout(r, 2));
              const slice = bytes.slice(offset, offset + 64);
              offset += 64;
              return { done: false, value: slice };
            }
          };
        }
      }
    };
  };
}

/* ------------------------------------------------------------------ *
 * Run one task on one model; never throws — errors become a failed row.
 * ------------------------------------------------------------------ */
async function runOne(task, model, apiKey) {
  const started = Date.now();
  try {
    const result = await ScribeAI.generateBrief({
      apiKey,
      model: model.id,
      article: { title: task.title, text: task.text },
      fetchImpl: MOCK ? makeMockFetch(task) : undefined
    });
    return {
      taskId: task.id,
      domain: task.domain,
      model: model.id,
      success: result.ok,
      validJsonFirstTry: result.validFirstTry,
      retried: result.retried,
      transportRetries: result.transportRetries || 0,
      fenceStripped: result.fenceStripped,
      latencyMs: result.latencyMs,
      ttftMs: result.ttftMs,
      tokensIn: result.usage.promptTokens,
      tokensOut: result.usage.outputTokens,
      costUsd: result.costUsd,
      errors: result.errors,
      error: null
    };
  } catch (err) {
    return {
      taskId: task.id,
      domain: task.domain,
      model: model.id,
      success: false,
      validJsonFirstTry: false,
      retried: false,
      transportRetries: err.transportRetries || 0,
      fenceStripped: false,
      latencyMs: Date.now() - started,
      ttftMs: null,
      tokensIn: 0,
      tokensOut: 0,
      costUsd: 0,
      errors: [],
      error: err.message
    };
  }
}

function summarise(rows, model) {
  const mine = rows.filter((r) => r.model === model.id);
  const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  return {
    model: model.id,
    label: model.label,
    tasks: mine.length,
    successes: mine.filter((r) => r.success).length,
    successRate: mine.length ? mine.filter((r) => r.success).length / mine.length : 0,
    validFirstTry: mine.filter((r) => r.validJsonFirstTry).length,
    validFirstTryRate: mine.length
      ? mine.filter((r) => r.validJsonFirstTry).length / mine.length
      : 0,
    retries: mine.filter((r) => r.retried).length,
    transportRetries: mine.reduce((a, r) => a + (r.transportRetries || 0), 0),
    avgLatencyMs: Math.round(avg(mine.map((r) => r.latencyMs))),
    avgTtftMs: Math.round(avg(mine.filter((r) => r.ttftMs !== null).map((r) => r.ttftMs))),
    totalTokensIn: mine.reduce((a, r) => a + r.tokensIn, 0),
    totalTokensOut: mine.reduce((a, r) => a + r.tokensOut, 0),
    totalCostUsd: mine.reduce((a, r) => a + r.costUsd, 0),
    avgCostUsd: avg(mine.map((r) => r.costUsd))
  };
}

const pct = (x) => (x * 100).toFixed(0) + '%';
const usd = (x) => '$' + x.toFixed(4);
const ms = (x) => (x === null || x === undefined ? '—' : x.toLocaleString('en-IN') + ' ms');

function toMarkdown(report) {
  const lines = [];
  lines.push('# Scribe It v2 — baseline results' + (report.mock ? ' (MOCK)' : ''));
  lines.push('');
  if (report.mock) {
    lines.push('> **MOCK RUN — canned replies, no real model was called.**');
    lines.push('> These numbers verify the harness only. Run without `--mock`');
    lines.push('> (with `GEMINI_API_KEY` set) for the real baseline.');
    lines.push('');
  }
  lines.push('Run at: ' + report.runAt + ' · Tasks: ' + report.taskCount +
    ' · Models: ' + report.summaries.map((s) => s.model).join(', '));
  lines.push('');
  lines.push('Success = schema-valid brief after at most one validation-feedback retry.');
  lines.push('Transport retries: HTTP 429/503 retried up to twice with 5s/15s backoff inside');
  lines.push('`ai.js`, counted separately from validation retries; latency and TTFT include');
  lines.push('any backoff wait. Requests pin `thinkingLevel: "low"` (see README).');
  lines.push('Cost is estimated from list prices in `ai.js` config; free-tier usage may bill $0.');
  lines.push('');
  lines.push('## Summary by model');
  lines.push('');
  lines.push('| Model | Tasks | Success rate | Valid JSON first try | Validation retries | Transport retries | Avg latency | Avg TTFT | Tokens in | Tokens out | Total cost | Avg cost/task |');
  lines.push('|---|---|---|---|---|---|---|---|---|---|---|---|');
  for (const s of report.summaries) {
    lines.push('| ' + s.label + ' (`' + s.model + '`) | ' + s.tasks +
      ' | ' + s.successes + '/' + s.tasks + ' (' + pct(s.successRate) + ')' +
      ' | ' + s.validFirstTry + '/' + s.tasks + ' (' + pct(s.validFirstTryRate) + ')' +
      ' | ' + s.retries +
      ' | ' + s.transportRetries +
      ' | ' + ms(s.avgLatencyMs) +
      ' | ' + ms(s.avgTtftMs) +
      ' | ' + s.totalTokensIn.toLocaleString('en-IN') +
      ' | ' + s.totalTokensOut.toLocaleString('en-IN') +
      ' | ' + usd(s.totalCostUsd) +
      ' | ' + usd(s.avgCostUsd) + ' |');
  }
  lines.push('');
  lines.push('## Per-task detail');
  lines.push('');
  lines.push('| Task | Model | Success | Valid 1st try | Retried | Transport retries | Fence stripped | Latency | TTFT | Tokens in/out | Cost | Error |');
  lines.push('|---|---|---|---|---|---|---|---|---|---|---|---|');
  for (const r of report.rows) {
    lines.push('| ' + r.taskId + ' | ' + r.model +
      ' | ' + (r.success ? '✓' : '✗') +
      ' | ' + (r.validJsonFirstTry ? '✓' : '✗') +
      ' | ' + (r.retried ? 'yes' : 'no') +
      ' | ' + (r.transportRetries || 0) +
      ' | ' + (r.fenceStripped ? 'yes' : 'no') +
      ' | ' + ms(r.latencyMs) +
      ' | ' + ms(r.ttftMs) +
      ' | ' + r.tokensIn.toLocaleString('en-IN') + ' / ' + r.tokensOut.toLocaleString('en-IN') +
      ' | ' + usd(r.costUsd) +
      ' | ' + (r.error || (r.errors.length ? r.errors.join('; ') : '—')) + ' |');
  }
  lines.push('');
  return lines.join('\n');
}

async function main() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!MOCK && !apiKey) {
    console.error('GEMINI_API_KEY is not set.');
    console.error('');
    console.error('Real baseline run (key from https://aistudio.google.com/apikey):');
    console.error('  GEMINI_API_KEY=<your-key> node baseline/run-baseline.mjs');
    console.error('');
    console.error('Or verify the harness without a key:');
    console.error('  node baseline/run-baseline.mjs --mock');
    process.exit(1);
  }

  const { tasks } = JSON.parse(readFileSync(join(HERE, 'tasks.json'), 'utf8'));
  const models = ScribeAI.AI_CONFIG.models;
  const rows = [];

  console.log((MOCK ? '[MOCK] ' : '') + 'Running ' + tasks.length + ' tasks × ' +
    models.length + ' models, sequentially…');
  for (const model of models) {
    for (const task of tasks) {
      const row = await runOne(task, model, MOCK ? 'mock-key-not-real' : apiKey);
      rows.push(row);
      console.log(
        '  ' + model.id.padEnd(24) + ' ' + task.id.padEnd(28) +
        (row.success ? '✓' : '✗') +
        (row.validJsonFirstTry ? ' valid-1st' : row.retried ? ' retried  ' : ' failed   ') +
        (row.transportRetries ? ' transport-retries=' + row.transportRetries : '') +
        ' ' + ms(row.latencyMs) + '  ' + usd(row.costUsd) +
        (row.error ? '  ERROR: ' + row.error : '')
      );
    }
  }

  const report = {
    mock: MOCK,
    runAt: new Date().toISOString(),
    taskCount: tasks.length,
    summaries: models.map((m) => summarise(rows, m)),
    rows
  };

  const stem = MOCK ? 'results.mock' : 'results';
  writeFileSync(join(HERE, stem + '.json'), JSON.stringify(report, null, 2) + '\n');
  writeFileSync(join(HERE, stem + '.md'), toMarkdown(report));
  console.log('');
  console.log('Wrote baseline/' + stem + '.json and baseline/' + stem + '.md');
  for (const s of report.summaries) {
    console.log(s.label + ': success ' + s.successes + '/' + s.tasks +
      ', valid-first-try ' + s.validFirstTry + '/' + s.tasks +
      ', transport retries ' + s.transportRetries +
      ', avg latency ' + ms(s.avgLatencyMs) +
      ', total cost ' + usd(s.totalCostUsd) + (MOCK ? '  [MOCK]' : ''));
  }
}

main().catch((err) => {
  console.error('Baseline run failed: ' + err.message);
  process.exit(1);
});
