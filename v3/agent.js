// Scribe It v3 — agentic core (EAG V4 Session 3).
// Shared between the extension popup (window.ScribeAgent) and Node tests.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ScribeAgent = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DEFAULT_MODEL = 'gemini-3.5-flash-lite';
  const MAX_ITERATIONS = 6;

  // ---- Tool schemas: clear names, described parameters -------------------
  const TOOL_SCHEMAS = [
    {
      name: 'extract_page_text',
      description:
        'Extract the readable text of a web page so you can summarise or answer questions about it. ' +
        'Omit "url" to read the page the user is currently viewing; provide "url" to fetch a specific page.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'Optional http(s) URL to fetch. Omit for the current tab.' },
          max_chars: { type: 'number', description: 'Optional cap on returned characters (default 8000, max 20000).' },
        },
        required: [],
      },
    },
    {
      name: 'calculate',
      description:
        'Evaluate a basic arithmetic expression exactly (use this instead of doing maths yourself). ' +
        'Supports + - * / % parentheses and decimals, e.g. "(1200 * 0.18) + 45".',
      parameters: {
        type: 'object',
        properties: {
          expression: { type: 'string', description: 'Arithmetic expression, numbers and + - * / % ( ) only.' },
        },
        required: ['expression'],
      },
    },
    {
      name: 'search_saved_notes',
      description:
        "Search the user's saved Scribe It notes/summaries by keyword. Use before answering questions " +
        'about things the user may have saved earlier.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Keywords to search for in note titles and content.' },
          limit: { type: 'number', description: 'Optional max results (default 5).' },
        },
        required: ['query'],
      },
    },
    {
      name: 'save_note',
      description:
        "Save a note (e.g. a summary you produced) to the user's Scribe It library so it can be found later with search_saved_notes.",
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Short descriptive title.' },
          content: { type: 'string', description: 'Full note text.' },
          tags: { type: 'array', items: { type: 'string' }, description: 'Optional tags.' },
        },
        required: ['title', 'content'],
      },
    },
  ];

  // ---- Safe calculator (no eval) ------------------------------------------
  function calculate(expression) {
    if (typeof expression !== 'string' || !expression.trim()) {
      throw new Error('calculate needs a non-empty "expression" string, e.g. {"expression": "12 * (3 + 4)"}.');
    }
    const tokens = expression.match(/\d+(?:\.\d+)?|[+\-*/%()]/g);
    if (!tokens || tokens.join('').replace(/\s/g, '') !== expression.replace(/\s/g, '')) {
      throw new Error(
        `Unsupported characters in expression "${expression}". Only numbers and + - * / % ( ) are allowed.`
      );
    }
    let pos = 0;
    const peek = () => tokens[pos];
    function parseExpr() {
      let v = parseTerm();
      while (peek() === '+' || peek() === '-') {
        const op = tokens[pos++];
        const r = parseTerm();
        v = op === '+' ? v + r : v - r;
      }
      return v;
    }
    function parseTerm() {
      let v = parseFactor();
      while (peek() === '*' || peek() === '/' || peek() === '%') {
        const op = tokens[pos++];
        const r = parseFactor();
        if ((op === '/' || op === '%') && r === 0) throw new Error('Division by zero in expression.');
        v = op === '*' ? v * r : op === '/' ? v / r : v % r;
      }
      return v;
    }
    function parseFactor() {
      const t = tokens[pos++];
      if (t === undefined) throw new Error('Expression ended unexpectedly — check for a missing number or closing ).');
      if (t === '-') return -parseFactor();
      if (t === '+') return parseFactor();
      if (t === '(') {
        const v = parseExpr();
        if (tokens[pos++] !== ')') throw new Error('Missing closing ) in expression.');
        return v;
      }
      const n = Number(t);
      if (Number.isNaN(n)) throw new Error(`Unexpected token "${t}" in expression.`);
      return n;
    }
    const result = parseExpr();
    if (pos !== tokens.length) throw new Error(`Unexpected trailing token "${tokens[pos]}" in expression.`);
    if (!Number.isFinite(result)) throw new Error('Expression did not produce a finite number.');
    return Math.round(result * 1e10) / 1e10;
  }

  // ---- Tools ---------------------------------------------------------------
  // deps: { extractPage(url|null) -> {title,url,text}, getNotes() -> [note], addNote(note) -> note }
  function createTools(deps) {
    return {
      async extract_page_text(args = {}) {
        const max = Math.min(Math.max(Number(args.max_chars) || 8000, 500), 20000);
        if (args.url !== undefined && !/^https?:\/\//i.test(String(args.url))) {
          throw new Error(`extract_page_text "url" must start with http:// or https:// (got "${args.url}"). Omit url to read the current tab.`);
        }
        const page = await deps.extractPage(args.url || null);
        if (!page || !page.text || !page.text.trim()) {
          throw new Error('No readable text found on that page. It may need login, or be mostly images/video. Try a different URL.');
        }
        const text = page.text.trim().slice(0, max);
        return { title: page.title || '(untitled)', url: page.url || args.url || '', chars: text.length, truncated: page.text.trim().length > max, text };
      },

      async calculate(args = {}) {
        return { expression: args.expression, result: calculate(args.expression) };
      },

      async search_saved_notes(args = {}) {
        if (!args.query || !String(args.query).trim()) {
          throw new Error('search_saved_notes needs a non-empty "query" string, e.g. {"query": "interest rates"}.');
        }
        const terms = String(args.query).toLowerCase().split(/\s+/).filter(Boolean);
        const limit = Math.min(Math.max(Number(args.limit) || 5, 1), 20);
        const notes = (await deps.getNotes()) || [];
        const scored = notes
          .map((n) => {
            const hay = `${n.title || ''} ${n.content || ''} ${(n.tags || []).join(' ')}`.toLowerCase();
            return { note: n, score: terms.filter((t) => hay.includes(t)).length };
          })
          .filter((s) => s.score > 0)
          .sort((a, b) => b.score - a.score)
          .slice(0, limit)
          .map(({ note }) => ({
            title: note.title,
            saved_at: note.saved_at || null,
            excerpt: String(note.content || '').slice(0, 400),
          }));
        return { query: args.query, count: scored.length, results: scored };
      },

      async save_note(args = {}) {
        if (!args.title || !String(args.title).trim()) throw new Error('save_note needs a non-empty "title".');
        if (!args.content || !String(args.content).trim()) throw new Error('save_note needs non-empty "content" — put the full summary text there.');
        const note = {
          title: String(args.title).trim(),
          content: String(args.content).trim(),
          tags: Array.isArray(args.tags) ? args.tags.map(String) : [],
          saved_at: new Date().toISOString(),
        };
        await deps.addNote(note);
        return { saved: true, title: note.title, chars: note.content.length };
      },
    };
  }

  // ---- Reply parsing --------------------------------------------------------
  function parseAgentReply(text) {
    if (typeof text !== 'string' || !text.trim()) throw new Error('Empty reply from model.');
    let s = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
    let obj;
    try {
      obj = JSON.parse(s);
    } catch {
      const start = s.indexOf('{');
      const end = s.lastIndexOf('}');
      if (start === -1 || end <= start) throw new Error('Model reply was not JSON. Reply with exactly one JSON object.');
      try {
        obj = JSON.parse(s.slice(start, end + 1));
      } catch {
        throw new Error('Model reply contained malformed JSON. Reply with exactly one valid JSON object, no prose around it.');
      }
    }
    if (obj.type === 'tool_call') {
      if (!obj.tool || typeof obj.tool !== 'string') throw new Error('tool_call reply is missing the "tool" name.');
      return { type: 'tool_call', reasoning: String(obj.reasoning || ''), tool: obj.tool, args: obj.args || {} };
    }
    if (obj.type === 'answer') {
      if (!obj.answer) throw new Error('answer reply is missing the "answer" text.');
      return { type: 'answer', reasoning: String(obj.reasoning || ''), answer: String(obj.answer) };
    }
    throw new Error(`Unknown reply type "${obj.type}". Use "tool_call" or "answer".`);
  }

  function systemPrompt() {
    return [
      'You are Scribe It, an agent inside a Chrome extension that helps the user read, summarise and remember web articles.',
      'Work step by step: think, call ONE tool, observe the result, repeat until you can answer.',
      'Reply with EXACTLY ONE JSON object per turn, no prose outside it, in one of these shapes:',
      '{"type":"tool_call","reasoning":"why this tool, briefly","tool":"<tool name>","args":{...}}',
      '{"type":"answer","reasoning":"how the tool results answer the goal","answer":"final answer for the user"}',
      'Always include a short "reasoning" so the user can follow your chain of thought.',
      'Use calculate for any arithmetic. Use search_saved_notes before claiming the user has nothing saved.',
      'If a tool returns an error, read it, fix the arguments, and retry or choose another tool.',
      '',
      'Available tools (JSON schemas):',
      JSON.stringify(TOOL_SCHEMAS, null, 2),
    ].join('\n');
  }

  async function callGemini({ apiKey, model, history, fetchImpl }) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt() }] },
        contents: history.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
        generationConfig: { temperature: 0.2, responseMimeType: 'application/json' },
      }),
    });
    if (!res.ok) {
      const body = typeof res.text === 'function' ? await res.text().catch(() => '') : '';
      throw new Error(`Gemini API error ${res.status}. ${body.slice(0, 300)} Check your API key in Scribe It options and the model name.`);
    }
    const data = await res.json();
    const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
    if (!text) throw new Error('Gemini returned no text (possibly blocked or empty candidate). Try rephrasing the goal.');
    return text;
  }

  // ---- The agent loop -------------------------------------------------------
  // Full history is resent on every LLM call. onStep(event) renders the chain.
  async function runAgent({ goal, apiKey, model = DEFAULT_MODEL, tools, fetchImpl, onStep = () => {}, maxIterations = MAX_ITERATIONS }) {
    if (!goal || !String(goal).trim()) throw new Error('Give the agent a goal first, e.g. "Summarise this page and save it".');
    if (!apiKey) throw new Error('No Gemini API key set. Open Scribe It options and paste your key.');
    const doFetch = fetchImpl || (typeof fetch !== 'undefined' ? fetch : null);
    if (!doFetch) throw new Error('No fetch implementation available.');

    const history = [{ role: 'user', content: `Goal: ${goal}` }];
    const steps = [];
    const emit = (e) => { steps.push(e); onStep(e); };

    for (let i = 1; i <= maxIterations; i++) {
      emit({ kind: 'llm_call', iteration: i, history_messages: history.length });
      const raw = await callGemini({ apiKey, model, history, fetchImpl: doFetch });
      history.push({ role: 'assistant', content: raw });

      let reply;
      try {
        reply = parseAgentReply(raw);
      } catch (err) {
        emit({ kind: 'parse_error', iteration: i, error: err.message, raw });
        history.push({ role: 'user', content: `Your last reply could not be parsed: ${err.message} Reply again with exactly one JSON object.` });
        continue;
      }

      if (reply.reasoning) emit({ kind: 'reasoning', iteration: i, text: reply.reasoning });

      if (reply.type === 'answer') {
        emit({ kind: 'answer', iteration: i, text: reply.answer });
        return { answer: reply.answer, steps, history, iterations: i };
      }

      emit({ kind: 'tool_call', iteration: i, tool: reply.tool, args: reply.args });
      let result;
      const fn = tools[reply.tool];
      if (!fn) {
        result = { error: `Unknown tool "${reply.tool}". Available tools: ${Object.keys(tools).join(', ')}.` };
      } else {
        try {
          result = await fn(reply.args || {});
        } catch (err) {
          result = { error: err.message };
        }
      }
      emit({ kind: 'tool_result', iteration: i, tool: reply.tool, result });
      history.push({
        role: 'user',
        content: `Tool result for ${reply.tool}:\n${JSON.stringify(result).slice(0, 12000)}\nContinue: call another tool or give the final answer.`,
      });
    }
    throw new Error(`Agent stopped after ${maxIterations} iterations without a final answer. Try a narrower goal.`);
  }

  return { DEFAULT_MODEL, MAX_ITERATIONS, TOOL_SCHEMAS, calculate, createTools, parseAgentReply, systemPrompt, runAgent };
});
