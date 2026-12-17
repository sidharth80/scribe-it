/*
 * Scribe It v2 — AI settings page.
 * The API key lives in chrome.storage.local under 'scribeItAiSettings'.
 * It is never logged, never synced (storage.local, not storage.sync),
 * and only ever sent to generativelanguage.googleapis.com as a header.
 */
'use strict';

const AI_SETTINGS_KEY = 'scribeItAiSettings';

const keyInput = document.getElementById('api-key');
const modelSelect = document.getElementById('model');
const modelHint = document.getElementById('model-hint');
const statusEl = document.getElementById('status');
const btnSave = document.getElementById('btn-save');
const btnTest = document.getElementById('btn-test');
const btnClear = document.getElementById('btn-clear');

function setStatus(msg, kind) {
  statusEl.textContent = msg || '';
  statusEl.className = 'status' + (kind ? ' ' + kind : '');
}

function describeModel(modelId) {
  const cfg = ScribeAI.modelConfig(modelId);
  if (!cfg) return '';
  return cfg.id + ' · $' + cfg.inputUsdPer1M.toFixed(2) + ' input / $' +
    cfg.outputUsdPer1M.toFixed(2) + ' output per 1M tokens (free tier available). ' +
    'You can still switch models per article in the reader.';
}

async function loadSettings() {
  const data = await chrome.storage.local.get(AI_SETTINGS_KEY);
  return data[AI_SETTINGS_KEY] || {};
}

async function saveSettings(settings) {
  await chrome.storage.local.set({ [AI_SETTINGS_KEY]: settings });
}

async function init() {
  // Model options come from ai.js config so this page can never drift
  // from the models the reader and baseline actually use.
  ScribeAI.AI_CONFIG.models.forEach((m) => {
    const opt = document.createElement('option');
    opt.value = m.id;
    opt.textContent = m.label;
    modelSelect.appendChild(opt);
  });

  const settings = await loadSettings();
  if (settings.apiKey) keyInput.value = settings.apiKey;
  // Saved choice wins; otherwise AI_CONFIG.defaultModelId (Flash-Lite —
  // see ai.js for the baseline reasoning), not merely the first option.
  modelSelect.value =
    (settings.defaultModel && ScribeAI.modelConfig(settings.defaultModel))
      ? settings.defaultModel
      : ScribeAI.AI_CONFIG.defaultModelId;
  modelHint.textContent = describeModel(modelSelect.value);
  if (settings.apiKey) setStatus('A key is saved in this browser.', 'success');
}

modelSelect.addEventListener('change', () => {
  modelHint.textContent = describeModel(modelSelect.value);
});

btnSave.addEventListener('click', async () => {
  const apiKey = keyInput.value.trim();
  if (!apiKey) {
    setStatus('Paste an API key first — or use “Remove key” to clear the saved one.', 'error');
    return;
  }
  await saveSettings({ apiKey, defaultModel: modelSelect.value });
  setStatus('Saved. Open any article in the reader and choose “Generate AI brief”.', 'success');
});

btnTest.addEventListener('click', async () => {
  const apiKey = keyInput.value.trim();
  if (!apiKey) {
    setStatus('Paste an API key first, then test.', 'error');
    return;
  }
  btnTest.disabled = true;
  setStatus('Contacting Gemini…');
  try {
    const result = await ScribeAI.testConnection({ apiKey, model: modelSelect.value });
    setStatus(result.message, result.ok ? 'success' : 'error');
    if (result.ok) {
      // A working key is worth keeping: save it so the reader just works.
      await saveSettings({ apiKey, defaultModel: modelSelect.value });
    }
  } finally {
    btnTest.disabled = false;
  }
});

btnClear.addEventListener('click', async () => {
  await chrome.storage.local.remove(AI_SETTINGS_KEY);
  keyInput.value = '';
  setStatus('Key removed from this browser.', 'success');
});

init();
