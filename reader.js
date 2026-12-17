'use strict';

const params = new URLSearchParams(location.search);
const src = params.get('src') || 'current';
const queueId = params.get('id');

let currentArticle = null;
let fontScale = 1;

const articleEl = document.getElementById('article');
const errorBox = document.getElementById('error-box');
const errorText = document.getElementById('error-text');
const bodyEl = document.getElementById('a-body');
const btnQueue = document.getElementById('btn-queue');

function showError(msg) {
  errorText.textContent = msg;
  errorBox.hidden = false;
  articleEl.hidden = true;
}

async function refreshQueueButton() {
  if (!currentArticle) return;
  const found = await scribeIsQueued(currentArticle.url);
  if (found) {
    btnQueue.textContent = 'In queue ✓';
    btnQueue.classList.add('in-queue');
    btnQueue.disabled = true;
  } else {
    btnQueue.textContent = 'Add to queue';
    btnQueue.classList.remove('in-queue');
    btnQueue.disabled = false;
  }
}

function applyFontScale() {
  bodyEl.style.fontSize = Math.round(18 * fontScale) + 'px';
}

function render(article) {
  currentArticle = article;
  document.title = article.title + ' — Scribe It';
  document.getElementById('a-title').textContent = article.title;
  document.getElementById('a-source').textContent = article.siteName || '';
  document.getElementById('a-byline').textContent = article.byline || '';
  document.getElementById('a-date').textContent = article.datePublished || '';
  document.getElementById('a-stats').textContent =
    article.wordCount.toLocaleString('en-IN') + ' words · ' + article.readingTime + ' min read';
  const urlEl = document.getElementById('a-url');
  urlEl.textContent = article.url;
  urlEl.href = article.url;
  bodyEl.innerHTML = article.contentHTML;
  articleEl.hidden = false;
  errorBox.hidden = true;
  applyFontScale();
  refreshQueueButton();
}

async function init() {
  const prefs = await scribeGetPrefs();
  fontScale = prefs.fontScale || 1;

  let article = null;
  if (src === 'queue' && queueId) {
    article = await scribeFindInQueue(queueId);
    if (!article) { showError('That article is no longer in your queue.'); return; }
  } else {
    article = await scribeGetCurrent();
    if (!article) {
      showError('No article has been cleaned yet. Open a web article, click the Scribe It icon, and choose “Clean & preview this article”.');
      return;
    }
  }
  if (!article.ok) { showError(article.reason || 'This page could not be cleaned.'); return; }
  render(article);
}

document.getElementById('font-up').addEventListener('click', async () => {
  fontScale = Math.min(1.5, Math.round((fontScale + 0.1) * 10) / 10);
  applyFontScale();
  await scribeSetPrefs({ fontScale });
});
document.getElementById('font-down').addEventListener('click', async () => {
  fontScale = Math.max(0.8, Math.round((fontScale - 0.1) * 10) / 10);
  applyFontScale();
  await scribeSetPrefs({ fontScale });
});
document.getElementById('btn-pdf').addEventListener('click', () => window.print());
document.getElementById('btn-queue-open').addEventListener('click', () => {
  location.href = chrome.runtime.getURL('queue.html');
});
btnQueue.addEventListener('click', async () => {
  if (!currentArticle) return;
  await scribeAddToQueue(currentArticle);
  refreshQueueButton();
});

/* ------------------------------------------------------------------ *
 * v2: AI brief panel.
 * Streams the model's raw JSON into the collapsible <pre> as it arrives,
 * then renders the schema-validated brief as a card plus a metrics line.
 * All model/validation logic lives in ai.js (window.ScribeAI); this code
 * is only UI state. The API key is read from chrome.storage.local (set on
 * the options page) and never displayed or logged.
 * ------------------------------------------------------------------ */
const AI_SETTINGS_KEY = 'scribeItAiSettings';
const aiModelSelect = document.getElementById('ai-model');
const btnAiBrief = document.getElementById('btn-ai-brief');
const aiStatus = document.getElementById('ai-status');
const aiRawWrap = document.getElementById('ai-raw-wrap');
const aiRaw = document.getElementById('ai-raw');
const aiCard = document.getElementById('ai-card');
const aiMetrics = document.getElementById('ai-metrics');

async function getAiSettings() {
  const data = await chrome.storage.local.get(AI_SETTINGS_KEY);
  return data[AI_SETTINGS_KEY] || {};
}

function setAiStatus(html, kind) {
  aiStatus.innerHTML = html || '';
  aiStatus.className = 'ai-status' + (kind ? ' ' + kind : '');
}

function openAiSettings() {
  if (chrome.runtime.openOptionsPage) chrome.runtime.openOptionsPage();
  else chrome.tabs.create({ url: chrome.runtime.getURL('options.html') });
}

async function initAiPanel() {
  ScribeAI.AI_CONFIG.models.forEach((m) => {
    const opt = document.createElement('option');
    opt.value = m.id;
    opt.textContent = m.label;
    aiModelSelect.appendChild(opt);
  });
  const settings = await getAiSettings();
  // Saved choice wins; otherwise AI_CONFIG.defaultModelId (Flash-Lite —
  // see ai.js for the baseline reasoning), not merely the first option.
  aiModelSelect.value =
    (settings.defaultModel && ScribeAI.modelConfig(settings.defaultModel))
      ? settings.defaultModel
      : ScribeAI.AI_CONFIG.defaultModelId;
  if (!settings.apiKey) {
    setAiStatus('Add your free Gemini API key in <a href="#" id="ai-settings-link">AI settings</a> to generate a brief.');
    document.getElementById('ai-settings-link').addEventListener('click', (e) => {
      e.preventDefault();
      openAiSettings();
    });
  }
}

function renderBriefCard(brief) {
  document.getElementById('ai-tldr').textContent = brief.tldr;

  const points = document.getElementById('ai-points');
  points.innerHTML = '';
  brief.keyPoints.forEach((point) => {
    const li = document.createElement('li');
    li.textContent = point;
    points.appendChild(li);
  });

  const topics = document.getElementById('ai-topics');
  topics.innerHTML = '';
  brief.topics.forEach((topic) => {
    const chip = document.createElement('span');
    chip.className = 'ai-chip';
    chip.textContent = topic;
    topics.appendChild(chip);
  });

  document.getElementById('ai-facts').textContent =
    'Difficulty: ' + brief.difficulty +
    ' · Reading time: ~' + brief.readingMinutes + ' min' +
    ' · Sentiment: ' + brief.sentiment;

  aiCard.hidden = false;
}

function renderMetrics(result) {
  const cfg = ScribeAI.modelConfig(result.model);
  const badge = result.validFirstTry
    ? '✓ valid JSON first try'
    : '↻ recovered after 1 retry';
  aiMetrics.textContent =
    (cfg ? cfg.label : result.model) +
    ' · first token ' + (result.ttftMs === null ? '—' : (result.ttftMs / 1000).toFixed(2) + 's') +
    ' · total ' + (result.latencyMs / 1000).toFixed(2) + 's' +
    ' · tokens ' + result.usage.promptTokens.toLocaleString('en-IN') + ' in / ' +
      result.usage.outputTokens.toLocaleString('en-IN') + ' out' +
    ' · est. cost $' + result.costUsd.toFixed(4) +
    ' · ' + badge +
    (result.transportRetries
      ? ' · ' + result.transportRetries + ' transport ' +
        (result.transportRetries === 1 ? 'retry' : 'retries') + ' (429/503 backoff)'
      : '') +
    (result.fenceStripped ? ' · markdown fence stripped' : '');
  aiMetrics.hidden = false;
}

btnAiBrief.addEventListener('click', async () => {
  if (!currentArticle) return;
  const settings = await getAiSettings();
  if (!settings.apiKey) {
    setAiStatus('No API key yet. Add your free Gemini API key in <a href="#" id="ai-settings-link">AI settings</a> first.', 'error');
    document.getElementById('ai-settings-link').addEventListener('click', (e) => {
      e.preventDefault();
      openAiSettings();
    });
    return;
  }

  btnAiBrief.disabled = true;
  btnAiBrief.textContent = 'Generating…';
  aiCard.hidden = true;
  aiMetrics.hidden = true;
  aiRaw.textContent = '';
  aiRawWrap.hidden = false;
  aiRawWrap.open = true;
  setAiStatus('Streaming from ' + aiModelSelect.value + '…');

  try {
    const result = await ScribeAI.generateBrief({
      apiKey: settings.apiKey,
      model: aiModelSelect.value,
      // The extractor stores contentHTML, not plain text; the rendered
      // body's textContent is the same article without markup.
      article: { title: currentArticle.title, text: bodyEl.textContent },
      onToken: (delta, accumulated, attempt) => {
        aiRaw.textContent = (attempt === 2 ? aiRaw.dataset.firstAttempt + '\n\n— retry —\n' : '') + accumulated;
        aiRaw.scrollTop = aiRaw.scrollHeight;
      },
      onRetry: (errors) => {
        aiRaw.dataset.firstAttempt = aiRaw.textContent;
        setAiStatus('First reply failed schema validation (' + errors.length +
          ' error' + (errors.length === 1 ? '' : 's') + ') — retrying once with the errors fed back…');
      }
    });

    if (result.ok) {
      renderBriefCard(result.brief);
      renderMetrics(result);
      setAiStatus(result.validFirstTry
        ? 'Brief ready — the model returned schema-valid JSON first try.'
        : 'Brief ready — recovered after one validation-feedback retry.', 'success');
      aiRawWrap.open = false;
    } else {
      // Clean failure: the retry also failed validation. Show why.
      setAiStatus('The model could not produce a schema-valid brief after one retry. ' +
        'Remaining errors: ' + result.errors.join('; ') +
        ' Try again, or switch models.', 'error');
      renderMetrics(result);
    }
  } catch (err) {
    // Network/HTTP failure (bad key, offline, quota…) — ai.js throws
    // only for these, with a readable message.
    setAiStatus(err.message, 'error');
  } finally {
    btnAiBrief.disabled = false;
    btnAiBrief.textContent = 'Generate AI brief';
  }
});

init();
initAiPanel();
