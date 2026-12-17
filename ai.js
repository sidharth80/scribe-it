/*
 * Scribe It v2 — AI brief layer (EAG V4 Session 2).
 *
 * One shared file, no build step, no dependencies. It runs in three places:
 *   1. the extension reader page   (loaded via <script src="ai.js">)
 *   2. the extension options page  (test-connection button)
 *   3. Node                        (baseline harness + tests, via require)
 * The UMD-style guard at the bottom is what makes that possible.
 *
 * The contract this file implements, in one paragraph:
 *   We ask the model for ONLY a JSON object matching BRIEF_SCHEMA below.
 *   We stream the reply token-by-token so the UI can show it arriving.
 *   We then parse and validate it ourselves (validateBrief). If parsing or
 *   validation fails, we make exactly ONE retry whose prompt contains the
 *   validation errors and the invalid output, asking for corrected JSON.
 *   If the retry also fails, we return a clean failure object — validation
 *   problems never throw. Only network/HTTP problems throw, with a
 *   human-readable message.
 *
 *   Two different retries live here; do not confuse them:
 *     - TRANSPORT retry (streamGemini): HTTP 429/503 ("high demand") is
 *       transient, so the same request is retried up to 2 more times with
 *       backoff (5s, then 15s). Counted as `transportRetries`.
 *     - VALIDATION retry (generateBrief): exactly one retry with the
 *       schema errors fed back, as described above. Counted as `retried`.
 *   A transport retry never consumes the validation retry, and vice versa.
 *
 * Deliberate choice: we do NOT use Gemini's responseSchema / structured
 * output mode. The assignment is to demonstrate schema validation and a
 * feedback retry in our own code, so our validator is the gate. We also do
 * not set responseMimeType: plain-text streaming keeps the raw model output
 * visible in the UI (including the occasional markdown fence, which the
 * parser strips and records).
 */
'use strict';

(function (global) {

  /* ------------------------------------------------------------------ *
   * Configuration — the single place model IDs and prices live.
   * Prices are USD per 1M tokens, checked against Google's pricing page
   * on 17 Dec 2026 (introductory rates valid through 31 Dec 2026; the
   * submitted baseline ran on a paid-tier key, so the estimate
   * approximates actual billed cost). Change them here only.
   * ------------------------------------------------------------------ */
  var AI_CONFIG = {
    apiBase: 'https://generativelanguage.googleapis.com/v1beta',
    // Article text sent to the model is truncated to this many characters
    // (~3,000 words). Enough for a brief; keeps cost and latency bounded.
    maxArticleChars: 12000,
    // Default model for the reader/options when the user hasn't chosen.
    // Baseline (17 Dec 2026): Flash-Lite was 10/10 valid-first-try at
    // ~3.5s avg latency vs Flash 6/10 (503 "high demand") at far higher
    // latency — for this latency-sensitive extraction task Lite is the
    // right default. Flash stays selectable per article.
    defaultModelId: 'gemini-3.5-flash-lite',
    // Transport retry for transient HTTP 429/503: up to 2 extra attempts,
    // waiting backoffMs[0] then backoffMs[1] between them.
    transportRetry: { maxRetries: 2, backoffMs: [5000, 15000] },
    models: [
      // Paid-tier key: on 17 Dec 2026 two baseline runs on a
      // free-tier key exhausted the 3.8 Flash daily quota
      // (20 requests/day - 429, ~1h14m retry) amid demand 503s
      // and 8-143s latencies at default thinking. The submitted
      // baseline therefore uses a paid-tier key, which removes
      // the quota ceiling (demand/latency may remain; transport
      // retry + thinkingLevel 'low' handle those). See README
      // 'Model notes'.
      {
        id: 'gemini-3.8-flash',
        label: 'Gemini 3.8 Flash',
        inputUsdPer1M: 0.75,
        outputUsdPer1M: 3.75
      },
      {
        id: 'gemini-3.5-flash-lite',
        label: 'Gemini 3.5 Flash-Lite',
        inputUsdPer1M: 0.30,
        outputUsdPer1M: 2.50
      }
    ]
  };

  function modelConfig(modelId) {
    for (var i = 0; i < AI_CONFIG.models.length; i++) {
      if (AI_CONFIG.models[i].id === modelId) return AI_CONFIG.models[i];
    }
    return null;
  }

  /* ------------------------------------------------------------------ *
   * The brief schema. This object is documentation AND the source the
   * validator checks against, so the two can never drift apart.
   * ------------------------------------------------------------------ */
  var BRIEF_SCHEMA = {
    tldr:           { type: 'string', maxLength: 280 },
    keyPoints:      { type: 'array', itemType: 'string', minItems: 3, maxItems: 5 },
    topics:         { type: 'array', itemType: 'string', minItems: 1, maxItems: 5 },
    difficulty:     { type: 'enum', values: ['beginner', 'intermediate', 'advanced'] },
    readingMinutes: { type: 'number', exclusiveMin: 0 },
    sentiment:      { type: 'enum', values: ['positive', 'neutral', 'negative', 'mixed'] }
  };

  /* ------------------------------------------------------------------ *
   * validateBrief(obj) -> { ok: boolean, errors: string[] }
   * Hand-rolled on purpose: no JSON-Schema library, every rule visible.
   * Error strings are written for two audiences — the user reading the
   * UI, and the model reading them in the retry prompt. So each error
   * names the field, what was expected, and what was received.
   * ------------------------------------------------------------------ */
  function validateBrief(obj) {
    var errors = [];

    if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) {
      return { ok: false, errors: ['root: expected a JSON object, got ' + describe(obj)] };
    }

    Object.keys(BRIEF_SCHEMA).forEach(function (field) {
      var rule = BRIEF_SCHEMA[field];
      var value = obj[field];

      if (value === undefined) {
        errors.push(field + ': missing (required)');
        return;
      }

      if (rule.type === 'string') {
        if (typeof value !== 'string') {
          errors.push(field + ': expected a string, got ' + describe(value));
        } else if (value.trim().length === 0) {
          errors.push(field + ': must not be empty');
        } else if (rule.maxLength && value.length > rule.maxLength) {
          errors.push(field + ': ' + value.length + ' characters, maximum is ' + rule.maxLength);
        }
      } else if (rule.type === 'array') {
        if (!Array.isArray(value)) {
          errors.push(field + ': expected an array of strings, got ' + describe(value));
        } else {
          if (value.length < rule.minItems || value.length > rule.maxItems) {
            errors.push(field + ': has ' + value.length + ' items, must have between ' +
              rule.minItems + ' and ' + rule.maxItems);
          }
          value.forEach(function (item, i) {
            if (typeof item !== 'string' || item.trim().length === 0) {
              errors.push(field + '[' + i + ']: expected a non-empty string, got ' + describe(item));
            }
          });
        }
      } else if (rule.type === 'enum') {
        if (rule.values.indexOf(value) === -1) {
          errors.push(field + ': "' + value + '" is not one of ' +
            rule.values.map(function (v) { return '"' + v + '"'; }).join(', '));
        }
      } else if (rule.type === 'number') {
        if (typeof value !== 'number' || !isFinite(value)) {
          errors.push(field + ': expected a number, got ' + describe(value));
        } else if (rule.exclusiveMin !== undefined && value <= rule.exclusiveMin) {
          errors.push(field + ': must be greater than ' + rule.exclusiveMin + ', got ' + value);
        }
      }
    });

    // Unknown fields are rejected too: the contract is exact, and telling
    // the model about an extra field in the retry is cheap.
    Object.keys(obj).forEach(function (field) {
      if (!BRIEF_SCHEMA[field]) errors.push(field + ': unexpected field, remove it');
    });

    return { ok: errors.length === 0, errors: errors };
  }

  function describe(value) {
    if (value === null) return 'null';
    if (Array.isArray(value)) return 'an array';
    return typeof value + ' ' + JSON.stringify(value);
  }

  /* ------------------------------------------------------------------ *
   * parseBriefText(rawText) -> { ok, brief?, errors[], fenceStripped }
   * Models sometimes wrap JSON in ```json fences despite being told not
   * to. We tolerate that (strip and record it — the baseline reports how
   * often it happens) rather than burning the one retry on formatting.
   * ------------------------------------------------------------------ */
  function parseBriefText(rawText) {
    var text = String(rawText || '').trim();
    var fenceStripped = false;
    var fenceMatch = text.match(/^```(?:json)?\s*\n?([\s\S]*?)\n?```$/);
    if (fenceMatch) {
      text = fenceMatch[1].trim();
      fenceStripped = true;
    }
    var parsed;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      return {
        ok: false,
        brief: null,
        fenceStripped: fenceStripped,
        errors: ['output is not valid JSON: ' + err.message]
      };
    }
    var result = validateBrief(parsed);
    return {
      ok: result.ok,
      brief: result.ok ? parsed : null,
      fenceStripped: fenceStripped,
      errors: result.errors
    };
  }

  /* ------------------------------------------------------------------ *
   * Prompts. The schema is spelled out in the prompt because the model
   * cannot see BRIEF_SCHEMA; keep the two in sync when editing.
   * ------------------------------------------------------------------ */
  var SCHEMA_FOR_PROMPT = [
    '{',
    '  "tldr": string, at most 280 characters, one or two sentences,',
    '  "keyPoints": array of 3 to 5 strings, each one key point from the article,',
    '  "topics": array of 1 to 5 short topic strings,',
    '  "difficulty": one of "beginner", "intermediate", "advanced",',
    '  "readingMinutes": number greater than 0, estimated reading time of the article,',
    '  "sentiment": one of "positive", "neutral", "negative", "mixed"',
    '}'
  ].join('\n');

  function truncateArticle(text) {
    var clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (clean.length <= AI_CONFIG.maxArticleChars) return { text: clean, truncated: false };
    return { text: clean.slice(0, AI_CONFIG.maxArticleChars), truncated: true };
  }

  function buildBriefPrompt(article) {
    var body = truncateArticle(article.text);
    return [
      'You are summarising an article for a reader who wants the gist before deciding to read it in full.',
      '',
      'Return ONLY a JSON object matching exactly this schema — no markdown fences, no commentary, no extra fields:',
      SCHEMA_FOR_PROMPT,
      '',
      'Article title: ' + (article.title || 'Untitled'),
      '',
      'Article text' + (body.truncated ? ' (truncated)' : '') + ':',
      body.text
    ].join('\n');
  }

  /* The retry prompt: show the model its own invalid output plus the exact
   * validation errors, and ask for corrected JSON only. This feedback loop
   * is the heart of the assignment. */
  function buildRetryPrompt(article, invalidOutput, errors) {
    return [
      buildBriefPrompt(article),
      '',
      '---',
      'Your previous reply was rejected by our schema validator.',
      '',
      'Your previous reply was:',
      invalidOutput,
      '',
      'Validation errors:',
      errors.map(function (e) { return '- ' + e; }).join('\n'),
      '',
      'Reply with ONLY the corrected JSON object matching the schema above. ' +
        'Fix every error listed. No markdown fences, no commentary.'
    ].join('\n');
  }

  /* ------------------------------------------------------------------ *
   * SSE parsing. Gemini's streamGenerateContent?alt=sse sends lines like
   *   data: {"candidates":[...],"usageMetadata":{...}}
   * separated by blank lines. Network chunks can split anywhere — even
   * mid-line — so the parser buffers partial lines and only emits whole
   * events. It is a tiny stateful object so tests can feed it awkward
   * chunk splits directly.
   * ------------------------------------------------------------------ */
  function createSseParser(onEvent) {
    var buffer = '';
    function handleLine(line) {
      var trimmed = line.replace(/\r$/, '');
      if (trimmed.indexOf('data:') !== 0) return; // blank lines, comments, event: lines
      var payload = trimmed.slice(5).trim();
      if (!payload || payload === '[DONE]') return;
      try {
        onEvent(JSON.parse(payload));
      } catch (err) {
        /* A single unparseable event should not kill the stream; the
         * final JSON validation is the real gate. */
      }
    }
    return {
      push: function (chunkText) {
        buffer += chunkText;
        var lines = buffer.split('\n');
        buffer = lines.pop(); // last piece may be an incomplete line
        lines.forEach(handleLine);
      },
      flush: function () {
        if (buffer) { handleLine(buffer); buffer = ''; }
      }
    };
  }

  /* Pull the text delta out of one streamed Gemini chunk. */
  function textFromChunk(chunk) {
    try {
      var parts = chunk.candidates[0].content.parts || [];
      return parts.map(function (p) { return p.text || ''; }).join('');
    } catch (err) {
      return '';
    }
  }

  function usageFromChunk(chunk) {
    var u = chunk && chunk.usageMetadata;
    if (!u) return null;
    return {
      promptTokens: u.promptTokenCount || 0,
      outputTokens: u.candidatesTokenCount || 0,
      totalTokens: u.totalTokenCount || 0
    };
  }

  /* ------------------------------------------------------------------ *
   * streamGemini({apiKey, model, prompt, onToken, fetchImpl,
   *               transportRetryDelaysMs, sleepImpl})
   *   -> { text, usage, ttftMs, latencyMs, transportRetries }
   * One streaming call, with transport retry (below). onToken(delta,
   * accumulatedText) fires per chunk. Throws Error with a readable
   * message (and `.status` / `.transportRetries` attached) on
   * HTTP/network failure.
   * fetchImpl is injectable so tests and the baseline --mock mode can
   * supply a fake fetch; in the browser and Node 18+ it defaults to the
   * global fetch. transportRetryDelaysMs / sleepImpl are injectable so
   * tests can use zero delays instead of really waiting out the backoff.
   *
   * Timing accounting (honest, end-to-end):
   *   latencyMs — whole operation, including failed attempts and backoff.
   *   ttftMs    — from operation start to the first token of the
   *               SUCCESSFUL attempt, so it too includes any backoff the
   *               user actually waited through. (A 503 arrives before
   *               any tokens, so no partial output is ever shown twice.)
   * ------------------------------------------------------------------ */
  async function streamGemini(opts) {
    var maxRetries = AI_CONFIG.transportRetry.maxRetries;
    var delays = opts.transportRetryDelaysMs || AI_CONFIG.transportRetry.backoffMs;
    var sleep = opts.sleepImpl || function (ms) {
      return new Promise(function (resolve) { setTimeout(resolve, ms); });
    };
    var startedAt = Date.now();
    var transportRetries = 0;

    for (;;) {
      var attemptStartedAt = Date.now();
      try {
        var result = await streamGeminiOnce(opts);
        result.transportRetries = transportRetries;
        result.latencyMs = Date.now() - startedAt;
        result.ttftMs = result.ttftMs === null
          ? null
          : (attemptStartedAt - startedAt) + result.ttftMs;
        return result;
      } catch (err) {
        var transient = err && (err.status === 429 || err.status === 503);
        if (!transient || transportRetries >= maxRetries) {
          if (err) err.transportRetries = transportRetries;
          throw err;
        }
        // Same request again after backoff — this is NOT the validation
        // retry; the model never saw a prompt it could answer wrongly.
        var delay = delays[Math.min(transportRetries, delays.length - 1)] || 0;
        transportRetries += 1;
        if (delay > 0) await sleep(delay);
      }
    }
  }

  /* A single streaming attempt. ttftMs/latencyMs here are relative to
   * this attempt only; streamGemini above rebases them to the whole
   * operation. HTTP failures throw with `.status` attached so the
   * transport-retry wrapper can tell transient (429/503) from final
   * (400/401/403 — bad request/key, retrying cannot help). */
  async function streamGeminiOnce(opts) {
    var fetchImpl = opts.fetchImpl || global.fetch;
    if (!fetchImpl) throw new Error('No fetch implementation available.');
    if (!opts.apiKey) throw new Error('No Gemini API key set. Add one in Scribe It AI settings.');

    var url = AI_CONFIG.apiBase + '/models/' + encodeURIComponent(opts.model) +
      ':streamGenerateContent?alt=sse';
    var startedAt = Date.now();
    var firstTokenAt = null;
    var text = '';
    var usage = null;

    var response;
    try {
      response = await fetchImpl(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          // Header auth (not ?key= in the URL) so the key never lands in
          // logs, history, or error messages that echo the URL.
          'x-goog-api-key': opts.apiKey
        },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: opts.prompt }] }],
          generationConfig: {
            temperature: 0.2,
            // Brief generation is latency-sensitive structured extraction,
            // not deep reasoning. Gemini Flash models default to thinking
            // level "medium", which made baseline successes take 8–143s
            // with TTFT ≈ total latency (the model thinks, then emits).
            // "low" keeps that reasoning short,
            // so pin it explicitly instead of inheriting the default.
            thinkingConfig: { thinkingLevel: 'low' }
          }
        })
      });
    } catch (err) {
      throw new Error('Could not reach the Gemini API (' + err.message + '). Check your connection.');
    }

    if (!response.ok) {
      var detail = '';
      try {
        var errBody = await response.json();
        detail = (errBody && errBody.error && errBody.error.message) || '';
      } catch (err) { /* body was not JSON; status line is enough */ }
      var httpError = new Error('Gemini API error ' + response.status +
        (detail ? ': ' + detail : '') +
        (response.status === 400 || response.status === 403
          ? ' — check that your API key is correct and enabled for the Gemini API.'
          : ''));
      httpError.status = response.status;
      throw httpError;
    }

    var parser = createSseParser(function (chunk) {
      var delta = textFromChunk(chunk);
      if (delta) {
        if (firstTokenAt === null) firstTokenAt = Date.now();
        text += delta;
        if (opts.onToken) opts.onToken(delta, text);
      }
      var u = usageFromChunk(chunk);
      if (u) usage = u; // final chunk carries the totals; keep the latest
    });

    // Read the body as a stream. TextDecoder with {stream:true} handles
    // multi-byte characters split across network chunks.
    var reader = response.body.getReader();
    var decoder = new TextDecoder();
    for (;;) {
      var read = await reader.read();
      if (read.done) break;
      parser.push(decoder.decode(read.value, { stream: true }));
    }
    parser.push(decoder.decode());
    parser.flush();

    var finishedAt = Date.now();
    return {
      text: text,
      usage: usage || { promptTokens: 0, outputTokens: 0, totalTokens: 0 },
      ttftMs: firstTokenAt === null ? null : firstTokenAt - startedAt,
      latencyMs: finishedAt - startedAt
    };
  }

  /* Cost estimate from config prices. usage may be one call's usage or a
   * sum across the first attempt + retry (generateBrief sums them). */
  function estimateCostUsd(modelId, usage) {
    var cfg = modelConfig(modelId);
    if (!cfg || !usage) return 0;
    return (usage.promptTokens / 1e6) * cfg.inputUsdPer1M +
           (usage.outputTokens / 1e6) * cfg.outputUsdPer1M;
  }

  function addUsage(a, b) {
    return {
      promptTokens: (a.promptTokens || 0) + (b.promptTokens || 0),
      outputTokens: (a.outputTokens || 0) + (b.outputTokens || 0),
      totalTokens: (a.totalTokens || 0) + (b.totalTokens || 0)
    };
  }

  /* ------------------------------------------------------------------ *
   * generateBrief({apiKey, model, article:{title,text}, onToken,
   *                onRetry, fetchImpl, transportRetryDelaysMs, sleepImpl})
   *   -> { ok, brief, rawText, validFirstTry, retried, transportRetries,
   *        fenceStripped, errors, usage, latencyMs, ttftMs, costUsd, model }
   *
   * Flow: stream attempt 1 -> parse + validate -> if invalid, exactly one
   * retry with the errors fed back -> parse + validate again.
   *   ok=true,  validFirstTry=true            first reply was valid
   *   ok=true,  retried=true                  recovered after 1 retry
   *   ok=false, retried=true, errors=[...]    still invalid; clean failure
   * onToken(delta, accumulated, attempt) — attempt is 1 or 2 so the UI can
   * label the retry stream. onRetry(errors) fires before the retry starts.
   * `retried` counts ONLY the validation retry; `transportRetries` counts
   * 429/503 backoff retries across both attempts (see streamGemini).
   * Latency is the whole operation including backoff; ttftMs is from
   * operation start to the first token of the first successful stream.
   * ------------------------------------------------------------------ */
  async function generateBrief(opts) {
    var article = opts.article || {};
    var startedAt = Date.now();

    var first = await streamGemini({
      apiKey: opts.apiKey,
      model: opts.model,
      prompt: buildBriefPrompt(article),
      fetchImpl: opts.fetchImpl,
      transportRetryDelaysMs: opts.transportRetryDelaysMs,
      sleepImpl: opts.sleepImpl,
      onToken: opts.onToken
        ? function (delta, acc) { opts.onToken(delta, acc, 1); }
        : null
    });

    var firstParse = parseBriefText(first.text);
    if (firstParse.ok) {
      return {
        ok: true,
        brief: firstParse.brief,
        rawText: first.text,
        validFirstTry: true,
        retried: false,
        transportRetries: first.transportRetries || 0,
        fenceStripped: firstParse.fenceStripped,
        errors: [],
        usage: first.usage,
        latencyMs: Date.now() - startedAt,
        ttftMs: first.ttftMs,
        costUsd: estimateCostUsd(opts.model, first.usage),
        model: opts.model
      };
    }

    // Exactly one retry, with the validator's errors fed back verbatim.
    if (opts.onRetry) opts.onRetry(firstParse.errors);
    var second;
    try {
      second = await streamGemini({
        apiKey: opts.apiKey,
        model: opts.model,
        prompt: buildRetryPrompt(article, first.text, firstParse.errors),
        fetchImpl: opts.fetchImpl,
        transportRetryDelaysMs: opts.transportRetryDelaysMs,
        sleepImpl: opts.sleepImpl,
        onToken: opts.onToken
          ? function (delta, acc) { opts.onToken(delta, acc, 2); }
          : null
      });
    } catch (err) {
      // Report transport retries from BOTH attempts on the thrown error,
      // so callers recording a failed row still see the full count.
      if (err) {
        err.transportRetries =
          (first.transportRetries || 0) + (err.transportRetries || 0);
      }
      throw err;
    }

    var secondParse = parseBriefText(second.text);
    var totalUsage = addUsage(first.usage, second.usage);
    return {
      ok: secondParse.ok,
      brief: secondParse.brief,
      rawText: second.text,
      firstRawText: first.text,
      validFirstTry: false,
      retried: true,
      transportRetries: (first.transportRetries || 0) + (second.transportRetries || 0),
      fenceStripped: firstParse.fenceStripped || secondParse.fenceStripped,
      errors: secondParse.ok ? [] : secondParse.errors,
      firstErrors: firstParse.errors,
      usage: totalUsage,
      latencyMs: Date.now() - startedAt,
      ttftMs: first.ttftMs,
      costUsd: estimateCostUsd(opts.model, totalUsage),
      model: opts.model
    };
  }

  /* ------------------------------------------------------------------ *
   * testConnection({apiKey, model, fetchImpl}) -> { ok, message }
   * A tiny non-streaming generateContent call ("Reply with: OK") so the
   * options page can prove the key works before the user needs it.
   * ------------------------------------------------------------------ */
  async function testConnection(opts) {
    var fetchImpl = opts.fetchImpl || global.fetch;
    if (!opts.apiKey) return { ok: false, message: 'Enter an API key first.' };
    try {
      var response = await fetchImpl(
        AI_CONFIG.apiBase + '/models/' + encodeURIComponent(opts.model) + ':generateContent',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': opts.apiKey
          },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: 'Reply with exactly: OK' }] }],
            generationConfig: {
              temperature: 0,
              // Aligned with generateBrief: thinkingLevel "low" so the
              // probe doesn't sit in default-medium thinking for tens of
              // seconds. maxOutputTokens raised from 8 so any thinking
              // tokens can't crowd out the two-letter reply itself.
              thinkingConfig: { thinkingLevel: 'low' },
              maxOutputTokens: 64
            }
          })
        }
      );
      if (!response.ok) {
        var detail = '';
        try {
          var errBody = await response.json();
          detail = (errBody && errBody.error && errBody.error.message) || '';
        } catch (err) { /* ignore */ }
        return {
          ok: false,
          message: 'Gemini API error ' + response.status + (detail ? ': ' + detail : '')
        };
      }
      var data = await response.json();
      var reply = textFromChunk(data).trim();
      return {
        ok: true,
        message: 'Connected. ' + opts.model + ' replied "' + (reply || '(empty)') + '".'
      };
    } catch (err) {
      return { ok: false, message: 'Could not reach the Gemini API: ' + err.message };
    }
  }

  var api = {
    AI_CONFIG: AI_CONFIG,
    BRIEF_SCHEMA: BRIEF_SCHEMA,
    modelConfig: modelConfig,
    validateBrief: validateBrief,
    parseBriefText: parseBriefText,
    buildBriefPrompt: buildBriefPrompt,
    buildRetryPrompt: buildRetryPrompt,
    createSseParser: createSseParser,
    streamGemini: streamGemini,
    generateBrief: generateBrief,
    estimateCostUsd: estimateCostUsd,
    testConnection: testConnection
  };

  // UMD-style export: Node (baseline/tests) gets module.exports; extension
  // pages get window.ScribeAI. No build step either way.
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  global.ScribeAI = api;

})(typeof window !== 'undefined' ? window : globalThis);
