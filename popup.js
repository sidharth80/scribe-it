'use strict';

const statusEl = document.getElementById('status');
const titleEl = document.getElementById('page-title');
const countEl = document.getElementById('queue-count');
const btnPreview = document.getElementById('btn-preview');
const btnAdd = document.getElementById('btn-queue-add');
const btnOpen = document.getElementById('btn-queue-open');

function setStatus(msg, kind) {
  statusEl.textContent = msg || '';
  statusEl.className = 'status' + (kind ? ' ' + kind : '');
}

function setBusy(busy) {
  btnPreview.disabled = busy;
  btnAdd.disabled = busy;
}

async function refreshCount() {
  const queue = await scribeGetQueue();
  countEl.textContent = queue.length;
}

async function activeTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs[0];
}

/* Injects the extractor into the current tab and runs it. */
async function extractFromActiveTab() {
  const tab = await activeTab();
  if (!tab || !tab.id) throw new Error('No active tab found.');
  if (!/^https?:/.test(tab.url || '')) {
    return { ok: false, reason: 'Scribe It works on regular web pages (http/https). Browser pages like chrome:// cannot be read.' };
  }
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['extractor.js'] });
  const results = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: () => window.__scribeExtractCurrent()
  });
  return results && results[0] ? results[0].result : { ok: false, reason: 'Extraction returned nothing.' };
}

async function onPreview() {
  setBusy(true);
  setStatus('Cleaning this article…');
  try {
    const article = await extractFromActiveTab();
    if (!article || !article.ok) {
      setStatus((article && article.reason) || 'Could not extract this page.', 'error');
      return;
    }
    await scribeSetCurrent(article);
    await chrome.tabs.create({ url: chrome.runtime.getURL('reader.html?src=current') });
    window.close();
  } catch (err) {
    setStatus('Something went wrong: ' + err.message, 'error');
  } finally {
    setBusy(false);
  }
}

async function onAddToQueue() {
  setBusy(true);
  setStatus('Extracting and saving…');
  try {
    const article = await extractFromActiveTab();
    if (!article || !article.ok) {
      setStatus((article && article.reason) || 'Could not extract this page.', 'error');
      return;
    }
    const { added, queue } = await scribeAddToQueue(article);
    countEl.textContent = queue.length;
    setStatus(added ? 'Added to your Kindle queue ✓' : 'Already in your queue ✓', 'success');
  } catch (err) {
    setStatus('Something went wrong: ' + err.message, 'error');
  } finally {
    setBusy(false);
  }
}

async function init() {
  const tab = await activeTab();
  titleEl.textContent = (tab && tab.title) || 'Untitled page';
  await refreshCount();
}

btnPreview.addEventListener('click', onPreview);
btnAdd.addEventListener('click', onAddToQueue);
btnOpen.addEventListener('click', async () => {
  await chrome.tabs.create({ url: chrome.runtime.getURL('queue.html') });
  window.close();
});

document.getElementById('link-ai-settings').addEventListener('click', (e) => {
  e.preventDefault();
  if (chrome.runtime.openOptionsPage) chrome.runtime.openOptionsPage();
  else chrome.tabs.create({ url: chrome.runtime.getURL('options.html') });
});

init();
