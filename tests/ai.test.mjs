/*
 * Scribe It v2 — tests for ai.js. No dependencies: node:test + node:assert.
 * Run from the scribe-it-v2 folder:  node --test tests/
 *
 * The fake fetch below returns canned Gemini-style SSE streams, so the
 * streaming parser, validator and retry loop are all exercised without
 * an API key or network.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ScribeAI = require('../ai.js');

const VALID_BRIEF = {
  tldr: 'A short summary of the article.',
  keyPoints: ['First point.', 'Second point.', 'Third point.'],
  topics: ['testing', 'ai'],
  difficulty: 'intermediate',
  readingMinutes: 4,
  sentiment: 'neutral'
};
const VALID_JSON = JSON.stringify(VALID_BRIEF);
const ARTICLE = { title: 'Test article', text: 'Some article text. '.repeat(50) };

/* Build a fake fetch that streams `replyText` as Gemini SSE chunks.
 * `replies` is a queue: each fetch call consumes the next reply, which is
 * how we simulate "invalid first, valid on retry". Chunk size is small
 * and deliberately awkward (7 bytes) so lines split mid-way. */
function fakeFetch(replies, usage = { promptTokenCount: 100, candidatesTokenCount: 50, totalTokenCount: 150 }) {
  const queue = [...replies];
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    const reply = queue.shift();
    if (reply === undefined) throw new Error('fakeFetch: no canned reply left');
    // Split the reply into two model chunks, then attach usage to the last.
    const mid = Math.floor(reply.length / 2);
    const events = [
      { candidates: [{ content: { parts: [{ text: reply.slice(0, mid) }] } }] },
      { candidates: [{ content: { parts: [{ text: reply.slice(mid) }] } }], usageMetadata: usage }
    ];
    const sse = events.map((e) => 'data: ' + JSON.stringify(e) + '\r\n\r\n').join('');
    const bytes = new TextEncoder().encode(sse);
    let offset = 0;
    return {
      ok: true,
      status: 200,
      body: {
        getReader() {
          return {
            async read() {
              if (offset >= bytes.length) return { done: true, value: undefined };
              const slice = bytes.slice(offset, offset + 7);
              offset += 7;
              return { done: false, value: slice };
            }
          };
        }
      }
    };
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

/* Fake fetch from a mixed queue: {status: 503} yields an HTTP error
 * response, {reply: '...'} streams that reply as SSE. For transport-
 * retry tests (429/503 then success, etc.). */
function fakeFetchSequence(items) {
  const queue = [...items];
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    const item = queue.shift();
    if (item === undefined) throw new Error('fakeFetchSequence: queue empty');
    if (item.status) {
      return {
        ok: false,
        status: item.status,
        json: async () => ({
          error: { message: item.message || 'This model is currently experiencing high demand.' }
        })
      };
    }
    return fakeFetch([item.reply])(url, options);
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

const NO_BACKOFF = { transportRetryDelaysMs: [0, 0] };

/* ---------------- validator ---------------- */

test('validator accepts a valid brief', () => {
  const result = ScribeAI.validateBrief(VALID_BRIEF);
  assert.equal(result.ok, true);
  assert.deepEqual(result.errors, []);
});

test('validator reports a missing field by name', () => {
  const broken = { ...VALID_BRIEF };
  delete broken.sentiment;
  const result = ScribeAI.validateBrief(broken);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.includes('sentiment') && e.includes('missing')));
});

test('validator rejects a wrong enum value and lists the allowed ones', () => {
  const result = ScribeAI.validateBrief({ ...VALID_BRIEF, difficulty: 'expert' });
  assert.equal(result.ok, false);
  const err = result.errors.find((e) => e.startsWith('difficulty'));
  assert.ok(err.includes('"expert"') && err.includes('"beginner"'));
});

test('validator enforces array bounds (keyPoints 3-5, topics 1-5)', () => {
  const tooFew = ScribeAI.validateBrief({ ...VALID_BRIEF, keyPoints: ['only', 'two'] });
  assert.ok(tooFew.errors.some((e) => e.startsWith('keyPoints')));
  const tooMany = ScribeAI.validateBrief({
    ...VALID_BRIEF,
    topics: ['a', 'b', 'c', 'd', 'e', 'f']
  });
  assert.ok(tooMany.errors.some((e) => e.startsWith('topics')));
});

test('validator enforces tldr length, readingMinutes > 0, and no extra fields', () => {
  const result = ScribeAI.validateBrief({
    ...VALID_BRIEF,
    tldr: 'x'.repeat(281),
    readingMinutes: 0,
    confidence: 0.9
  });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.startsWith('tldr')));
  assert.ok(result.errors.some((e) => e.startsWith('readingMinutes')));
  assert.ok(result.errors.some((e) => e.includes('confidence') && e.includes('unexpected')));
});

test('validator rejects non-objects', () => {
  assert.equal(ScribeAI.validateBrief(null).ok, false);
  assert.equal(ScribeAI.validateBrief([1, 2]).ok, false);
  assert.equal(ScribeAI.validateBrief('a string').ok, false);
});

/* ---------------- parsing / fences ---------------- */

test('parser strips markdown fences and records that it did', () => {
  const fenced = '```json\n' + VALID_JSON + '\n```';
  const result = ScribeAI.parseBriefText(fenced);
  assert.equal(result.ok, true);
  assert.equal(result.fenceStripped, true);
  assert.deepEqual(result.brief, VALID_BRIEF);
});

test('parser reports invalid JSON as a validation-style error', () => {
  const result = ScribeAI.parseBriefText('Sure! Here is your brief: {oops');
  assert.equal(result.ok, false);
  assert.ok(result.errors[0].includes('not valid JSON'));
});

/* ---------------- SSE parser ---------------- */

test('SSE parser survives chunk splits mid-line and mid-JSON', () => {
  const events = [];
  const parser = ScribeAI.createSseParser((e) => events.push(e));
  const wire =
    'data: {"candidates":[{"content":{"parts":[{"text":"hel"}]}}]}\n\n' +
    'data: {"candidates":[{"content":{"parts":[{"text":"lo"}]}}],"usageMetadata":{"totalTokenCount":9}}\n\n';
  // Feed one character at a time — the worst possible split.
  for (const ch of wire) parser.push(ch);
  parser.flush();
  assert.equal(events.length, 2);
  assert.equal(events[0].candidates[0].content.parts[0].text, 'hel');
  assert.equal(events[1].usageMetadata.totalTokenCount, 9);
});

/* ---------------- streaming + retry ---------------- */

test('valid first try: no retry, tokens stream, usage and cost recorded', async () => {
  const fetchImpl = fakeFetch([VALID_JSON]);
  const deltas = [];
  const result = await ScribeAI.generateBrief({
    apiKey: 'test-key',
    model: 'gemini-3.8-flash',
    article: ARTICLE,
    fetchImpl,
    onToken: (delta) => deltas.push(delta)
  });
  assert.equal(result.ok, true);
  assert.equal(result.validFirstTry, true);
  assert.equal(result.retried, false);
  assert.equal(fetchImpl.calls.length, 1);
  assert.equal(deltas.join(''), VALID_JSON);
  assert.deepEqual(result.usage, { promptTokens: 100, outputTokens: 50, totalTokens: 150 });
  assert.ok(result.ttftMs !== null && result.latencyMs >= result.ttftMs);
  // 100 in @ $0.75/1M + 50 out @ $3.75/1M
  assert.ok(Math.abs(result.costUsd - (100 * 0.75 + 50 * 3.75) / 1e6) < 1e-12);
  // Key travels in a header, never in the URL.
  assert.equal(fetchImpl.calls[0].options.headers['x-goog-api-key'], 'test-key');
  assert.ok(!fetchImpl.calls[0].url.includes('test-key'));
});

test('invalid then valid: exactly one retry, errors fed back in the prompt', async () => {
  const invalid = JSON.stringify({ ...VALID_BRIEF, difficulty: 'expert', keyPoints: ['one'] });
  const fetchImpl = fakeFetch([invalid, VALID_JSON]);
  let retryErrors = null;
  const result = await ScribeAI.generateBrief({
    apiKey: 'test-key',
    model: 'gemini-3.5-flash-lite',
    article: ARTICLE,
    fetchImpl,
    onRetry: (errors) => { retryErrors = errors; }
  });
  assert.equal(result.ok, true);
  assert.equal(result.validFirstTry, false);
  assert.equal(result.retried, true);
  assert.equal(fetchImpl.calls.length, 2);
  assert.ok(retryErrors.length >= 2);
  // The retry prompt must contain the validation errors and the bad output.
  const retryPrompt = JSON.parse(fetchImpl.calls[1].options.body).contents[0].parts[0].text;
  assert.ok(retryPrompt.includes('difficulty'));
  assert.ok(retryPrompt.includes('"expert"'));
  assert.ok(retryPrompt.includes('Validation errors:'));
  // Usage is summed across both attempts.
  assert.equal(result.usage.promptTokens, 200);
  assert.equal(result.usage.outputTokens, 100);
});

test('invalid then invalid: clean failure object, no throw, no second retry', async () => {
  const fetchImpl = fakeFetch(['not json at all', '{"tldr":"still wrong"}']);
  const result = await ScribeAI.generateBrief({
    apiKey: 'test-key',
    model: 'gemini-3.8-flash',
    article: ARTICLE,
    fetchImpl
  });
  assert.equal(result.ok, false);
  assert.equal(result.brief, null);
  assert.equal(result.retried, true);
  assert.ok(result.errors.length > 0);
  assert.equal(fetchImpl.calls.length, 2);
});

test('fence-wrapped valid JSON counts as valid first try', async () => {
  const fetchImpl = fakeFetch(['```json\n' + VALID_JSON + '\n```']);
  const result = await ScribeAI.generateBrief({
    apiKey: 'test-key',
    model: 'gemini-3.8-flash',
    article: ARTICLE,
    fetchImpl
  });
  assert.equal(result.ok, true);
  assert.equal(result.validFirstTry, true);
  assert.equal(result.fenceStripped, true);
});

test('HTTP error throws a readable message (and never echoes the key)', async () => {
  let callCount = 0;
  const fetchImpl = async () => {
    callCount += 1;
    return {
      ok: false,
      status: 403,
      json: async () => ({ error: { message: 'API key not valid. Please pass a valid API key.' } })
    };
  };
  await assert.rejects(
    ScribeAI.generateBrief({
      apiKey: 'secret-test-key',
      model: 'gemini-3.8-flash',
      article: ARTICLE,
      fetchImpl,
      ...NO_BACKOFF
    }),
    (err) => {
      assert.ok(err.message.includes('403'));
      assert.ok(err.message.includes('API key not valid'));
      assert.ok(!err.message.includes('secret-test-key'));
      assert.equal(err.status, 403);
      assert.equal(err.transportRetries, 0);
      return true;
    }
  );
  // 403 is not transient: exactly one call, no transport retry.
  assert.equal(callCount, 1);
});

/* ---------------- transport retry (429/503) ---------------- */

test('503 then valid: one transport retry, still valid first try', async () => {
  const fetchImpl = fakeFetchSequence([{ status: 503 }, { reply: VALID_JSON }]);
  const result = await ScribeAI.generateBrief({
    apiKey: 'test-key',
    model: 'gemini-3.8-flash',
    article: ARTICLE,
    fetchImpl,
    ...NO_BACKOFF
  });
  assert.equal(result.ok, true);
  assert.equal(result.validFirstTry, true);
  assert.equal(result.retried, false); // validation retry untouched
  assert.equal(result.transportRetries, 1);
  assert.equal(fetchImpl.calls.length, 2);
  // Same prompt resent — transport retry is not a new instruction.
  const prompts = fetchImpl.calls.map(
    (c) => JSON.parse(c.options.body).contents[0].parts[0].text);
  assert.equal(prompts[0], prompts[1]);
});

test('429 is also transport-retried', async () => {
  const fetchImpl = fakeFetchSequence([{ status: 429 }, { reply: VALID_JSON }]);
  const result = await ScribeAI.generateBrief({
    apiKey: 'test-key',
    model: 'gemini-3.5-flash-lite',
    article: ARTICLE,
    fetchImpl,
    ...NO_BACKOFF
  });
  assert.equal(result.ok, true);
  assert.equal(result.transportRetries, 1);
  assert.equal(fetchImpl.calls.length, 2);
});

test('503 three times: fails cleanly after 2 transport retries', async () => {
  const fetchImpl = fakeFetchSequence([{ status: 503 }, { status: 503 }, { status: 503 }]);
  await assert.rejects(
    ScribeAI.generateBrief({
      apiKey: 'test-key',
      model: 'gemini-3.8-flash',
      article: ARTICLE,
      fetchImpl,
      ...NO_BACKOFF
    }),
    (err) => {
      assert.equal(err.status, 503);
      assert.equal(err.transportRetries, 2);
      assert.ok(err.message.includes('503'));
      return true;
    }
  );
  assert.equal(fetchImpl.calls.length, 3); // initial + 2 retries, no more
});

test('backoff delays are injectable and latency/TTFT include the wait', async () => {
  const slept = [];
  const fetchImpl = fakeFetchSequence([{ status: 503 }, { reply: VALID_JSON }]);
  const result = await ScribeAI.generateBrief({
    apiKey: 'test-key',
    model: 'gemini-3.8-flash',
    article: ARTICLE,
    fetchImpl,
    transportRetryDelaysMs: [40, 9999],
    sleepImpl: async (ms) => {
      slept.push(ms);
      await new Promise((r) => setTimeout(r, ms));
    }
  });
  assert.deepEqual(slept, [40]); // first backoff only; second never needed
  assert.equal(result.transportRetries, 1);
  // Honest accounting: the wait the user sat through is in both numbers.
  assert.ok(result.latencyMs >= 35, 'latency includes backoff: ' + result.latencyMs);
  assert.ok(result.ttftMs >= 35, 'ttft includes backoff: ' + result.ttftMs);
  assert.ok(result.latencyMs >= result.ttftMs);
});

test('transport retry does not consume the one validation retry', async () => {
  const invalid = JSON.stringify({ ...VALID_BRIEF, difficulty: 'expert' });
  const fetchImpl = fakeFetchSequence([
    { status: 503 },       // transport failure on attempt 1
    { reply: invalid },    // attempt 1 answers, but invalid
    { reply: VALID_JSON }  // the one validation-feedback retry
  ]);
  const result = await ScribeAI.generateBrief({
    apiKey: 'test-key',
    model: 'gemini-3.8-flash',
    article: ARTICLE,
    fetchImpl,
    ...NO_BACKOFF
  });
  assert.equal(result.ok, true);
  assert.equal(result.validFirstTry, false);
  assert.equal(result.retried, true);
  assert.equal(result.transportRetries, 1);
  assert.equal(fetchImpl.calls.length, 3);
});

/* ---------------- request config ---------------- */

test('request pins thinkingLevel low and temperature 0.2', async () => {
  const fetchImpl = fakeFetch([VALID_JSON]);
  await ScribeAI.generateBrief({
    apiKey: 'test-key',
    model: 'gemini-3.8-flash',
    article: ARTICLE,
    fetchImpl
  });
  const body = JSON.parse(fetchImpl.calls[0].options.body);
  assert.equal(body.generationConfig.temperature, 0.2);
  assert.deepEqual(body.generationConfig.thinkingConfig, { thinkingLevel: 'low' });
});

test('default model is Flash-Lite and exists in config', () => {
  assert.equal(ScribeAI.AI_CONFIG.defaultModelId, 'gemini-3.5-flash-lite');
  assert.ok(ScribeAI.modelConfig(ScribeAI.AI_CONFIG.defaultModelId));
  // Flash remains available/selectable.
  assert.ok(ScribeAI.modelConfig('gemini-3.8-flash'));
});

/* ---------------- cost ---------------- */

test('cost calc uses per-model config prices', () => {
  const usage = { promptTokens: 1_000_000, outputTokens: 1_000_000, totalTokens: 2_000_000 };
  assert.equal(ScribeAI.estimateCostUsd('gemini-3.8-flash', usage), 0.75 + 3.75);
  assert.equal(ScribeAI.estimateCostUsd('gemini-3.5-flash-lite', usage), 0.30 + 2.50);
  assert.equal(ScribeAI.estimateCostUsd('no-such-model', usage), 0);
});
