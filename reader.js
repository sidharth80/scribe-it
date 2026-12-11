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

init();
