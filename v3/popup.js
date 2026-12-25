// Popup: wires the agent core (agent.js) to Chrome APIs and renders each step.
const $ = (id) => document.getElementById(id);

document.querySelectorAll('.examples button').forEach((b) =>
  b.addEventListener('click', () => { $('goal').value = b.dataset.goal; })
);
$('open-options').addEventListener('click', (e) => { e.preventDefault(); chrome.runtime.openOptionsPage(); });

async function extractPage(url) {
  if (url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Fetching ${url} failed with HTTP ${res.status}. Check the URL or open it in a tab and omit "url".`);
    const html = await res.text();
    const doc = new DOMParser().parseFromString(html, 'text/html');
    doc.querySelectorAll('script,style,nav,footer,header,aside').forEach((n) => n.remove());
    return { title: doc.title, url, text: doc.body ? doc.body.innerText : '' };
  }
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.id) throw new Error('No active tab found. Open the article tab, then run the agent again.');
  const [injected] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: () => {
      const clone = document.body.cloneNode(true);
      clone.querySelectorAll('script,style,nav,footer,header,aside').forEach((n) => n.remove());
      const main = clone.querySelector('article, main') || clone;
      return { title: document.title, url: location.href, text: main.innerText || '' };
    },
  });
  return injected.result;
}

const tools = window.ScribeAgent.createTools({
  extractPage,
  getNotes: async () => (await chrome.storage.local.get('scribeNotes')).scribeNotes || [],
  addNote: async (note) => {
    const notes = (await chrome.storage.local.get('scribeNotes')).scribeNotes || [];
    notes.push(note);
    await chrome.storage.local.set({ scribeNotes: notes });
  },
});

function renderStep(step) {
  const li = document.createElement('li');
  const label = {
    llm_call: `🤖 LLM call #${step.iteration} (history: ${step.history_messages} messages)`,
    reasoning: '💭 Reasoning',
    tool_call: `🔧 Tool call: ${step.tool}`,
    tool_result: `📥 Tool result: ${step.tool}`,
    parse_error: '⚠️ Unparseable reply (fed back to model)',
    answer: '✅ Final answer',
  }[step.kind] || step.kind;
  li.innerHTML = `<div class="kind"></div><pre></pre>`;
  li.querySelector('.kind').textContent = label;
  const body =
    step.kind === 'tool_call' ? JSON.stringify(step.args, null, 2)
    : step.kind === 'tool_result' ? JSON.stringify(step.result, null, 2).slice(0, 2000)
    : step.text || step.error || '';
  li.querySelector('pre').textContent = body;
  if (body) $('steps').appendChild(li);
  else if (step.kind === 'llm_call') $('steps').appendChild(li);
}

$('run').addEventListener('click', async () => {
  const goal = $('goal').value.trim();
  $('steps').innerHTML = '';
  $('answer').hidden = true;
  $('run').disabled = true;
  $('status').textContent = 'Agent running…';
  try {
    const { geminiApiKey, geminiModel } = await chrome.storage.local.get(['geminiApiKey', 'geminiModel']);
    const { answer, iterations } = await window.ScribeAgent.runAgent({
      goal,
      apiKey: geminiApiKey,
      model: geminiModel || window.ScribeAgent.DEFAULT_MODEL,
      tools,
      onStep: renderStep,
    });
    $('answer-text').textContent = answer;
    $('answer').hidden = false;
    $('status').textContent = `Done in ${iterations} LLM call(s).`;
  } catch (err) {
    $('status').textContent = `Error: ${err.message}`;
  } finally {
    $('run').disabled = false;
  }
});
