import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const A = require('../agent.js');

function fakeDeps() {
  const notes = [{ title: 'Rates note', content: 'Interest rates rose 0.25 percent', tags: ['econ'], saved_at: '2026-12-01' }];
  return {
    notes,
    deps: {
      extractPage: async (url) => ({ title: 'Demo Article', url: url || 'https://example.com/a', text: 'Hello world. '.repeat(50) }),
      getNotes: async () => notes,
      addNote: async (n) => notes.push(n),
    },
  };
}
const geminiReply = (obj) => ({
  ok: true,
  json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(obj) }] } }] }),
});

test('calculate: precedence, parentheses, decimals', () => {
  assert.equal(A.calculate('2 + 3 * 4'), 14);
  assert.equal(A.calculate('(2 + 3) * 4'), 20);
  assert.equal(A.calculate('1200 * 0.18'), 216);
  assert.equal(A.calculate('-5 + 10 % 3'), -4);
});

test('calculate: helpful errors', () => {
  assert.throws(() => A.calculate('2 / 0'), /Division by zero/);
  assert.throws(() => A.calculate('alert(1)'), /Unsupported characters/);
  assert.throws(() => A.calculate(''), /non-empty/);
  assert.throws(() => A.calculate('(2 + 3'), /closing \)/);
});

test('parseAgentReply: plain, fenced, and embedded JSON', () => {
  assert.equal(A.parseAgentReply('{"type":"answer","reasoning":"r","answer":"hi"}').answer, 'hi');
  assert.equal(A.parseAgentReply('```json\n{"type":"tool_call","tool":"calculate","args":{"expression":"1+1"}}\n```').tool, 'calculate');
  assert.equal(A.parseAgentReply('Sure! {"type":"answer","answer":"x"} done').answer, 'x');
  assert.throws(() => A.parseAgentReply('no json here'), /not JSON/);
  assert.throws(() => A.parseAgentReply('{"type":"nope"}'), /Unknown reply type/);
});

test('tools: extract truncates, search finds, save persists', async () => {
  const { deps, notes } = fakeDeps();
  const tools = A.createTools(deps);
  const page = await tools.extract_page_text({ max_chars: 500 });
  assert.equal(page.chars, 500);
  assert.equal(page.truncated, true);
  await assert.rejects(() => tools.extract_page_text({ url: 'ftp://x' }), /http/);
  const found = await tools.search_saved_notes({ query: 'interest rates' });
  assert.equal(found.count, 1);
  await assert.rejects(() => tools.search_saved_notes({ query: '' }), /non-empty/);
  const saved = await tools.save_note({ title: 'New', content: 'Body text', tags: ['t'] });
  assert.equal(saved.saved, true);
  assert.equal(notes.length, 2);
  await assert.rejects(() => tools.save_note({ title: 'x' }), /content/);
});

test('agent loop: multiple LLM calls, full history, tool results fed back', async () => {
  const { deps } = fakeDeps();
  const tools = A.createTools(deps);
  const script = [
    { type: 'tool_call', reasoning: 'Read the page first.', tool: 'extract_page_text', args: {} },
    { type: 'tool_call', reasoning: 'Now compute reading time.', tool: 'calculate', args: { expression: '650 / 200' } },
    { type: 'tool_call', reasoning: 'Save a note.', tool: 'save_note', args: { title: 'Demo summary', content: 'Hello world article.' } },
    { type: 'answer', reasoning: 'All steps done.', answer: 'Saved. Reading time 3.25 minutes.' },
  ];
  const requests = [];
  const fetchImpl = async (url, opts) => {
    requests.push(JSON.parse(opts.body));
    return geminiReply(script[requests.length - 1]);
  };
  const steps = [];
  const out = await A.runAgent({ goal: 'Summarise and save', apiKey: 'test', tools, fetchImpl, onStep: (s) => steps.push(s) });
  assert.match(out.answer, /3\.25/);
  assert.equal(out.iterations, 4);
  assert.equal(requests.length, 4);
  // Full history resent: each request has more contents than the previous.
  const sizes = requests.map((r) => r.contents.length);
  assert.deepEqual(sizes, [1, 3, 5, 7]);
  // Tool result appears in the history sent to the next call.
  assert.match(JSON.stringify(requests[1].contents), /Demo Article/);
  assert.deepEqual(
    steps.filter((s) => s.kind === 'tool_call').map((s) => s.tool),
    ['extract_page_text', 'calculate', 'save_note']
  );
  assert.ok(steps.some((s) => s.kind === 'reasoning'));
});

test('agent loop: tool error is fed back and agent recovers', async () => {
  const { deps } = fakeDeps();
  const tools = A.createTools(deps);
  const script = [
    { type: 'tool_call', reasoning: 'Try maths.', tool: 'calculate', args: { expression: '1/0' } },
    { type: 'tool_call', reasoning: 'Fix it.', tool: 'calculate', args: { expression: '1/2' } },
    { type: 'answer', reasoning: 'Done.', answer: '0.5' },
  ];
  let n = 0;
  const out = await A.runAgent({ goal: 'maths', apiKey: 'test', tools, fetchImpl: async () => geminiReply(script[n++]) });
  assert.equal(out.answer, '0.5');
  assert.match(JSON.stringify(out.history), /Division by zero/);
});

test('agent loop: unknown tool and unparseable reply recover; max iterations enforced', async () => {
  const { deps } = fakeDeps();
  const tools = A.createTools(deps);
  const script = [
    { type: 'tool_call', reasoning: 'oops', tool: 'fly_to_moon', args: {} },
    { type: 'answer', reasoning: 'ok', answer: 'recovered' },
  ];
  let n = 0;
  const out = await A.runAgent({ goal: 'x', apiKey: 'test', tools, fetchImpl: async () => geminiReply(script[n++]) });
  assert.equal(out.answer, 'recovered');

  await assert.rejects(
    () =>
      A.runAgent({
        goal: 'loop forever',
        apiKey: 'test',
        tools,
        maxIterations: 3,
        fetchImpl: async () => geminiReply({ type: 'tool_call', reasoning: 'again', tool: 'calculate', args: { expression: '1+1' } }),
      }),
    /stopped after 3 iterations/
  );
});

test('agent loop: missing key / goal errors are helpful', async () => {
  const { deps } = fakeDeps();
  await assert.rejects(() => A.runAgent({ goal: 'x', apiKey: '', tools: A.createTools(deps), fetchImpl: async () => {} }), /API key/);
  await assert.rejects(() => A.runAgent({ goal: ' ', apiKey: 'k', tools: A.createTools(deps), fetchImpl: async () => {} }), /goal/);
});
