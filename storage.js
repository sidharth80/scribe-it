/*
 * Scribe It — shared storage helpers (used by popup, reader and queue pages).
 * The reading queue lives in chrome.storage.local under one key.
 */
'use strict';

const SCRIBE_QUEUE_KEY = 'scribeItQueue';
const SCRIBE_CURRENT_KEY = 'scribeItCurrent';
const SCRIBE_PREFS_KEY = 'scribeItPrefs';

function scribeMakeId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

async function scribeGetQueue() {
  const data = await chrome.storage.local.get(SCRIBE_QUEUE_KEY);
  return Array.isArray(data[SCRIBE_QUEUE_KEY]) ? data[SCRIBE_QUEUE_KEY] : [];
}

async function scribeSetQueue(queue) {
  await chrome.storage.local.set({ [SCRIBE_QUEUE_KEY]: queue });
}

/* Adds an article to the queue (deduplicated by URL). Returns {added, item, queue}. */
async function scribeAddToQueue(article) {
  const queue = await scribeGetQueue();
  const existing = queue.find((a) => a.url && a.url === article.url);
  if (existing) return { added: false, item: existing, queue };
  const item = Object.assign({}, article, { id: scribeMakeId(), savedAt: Date.now() });
  queue.unshift(item);
  await scribeSetQueue(queue);
  return { added: true, item, queue };
}

async function scribeRemoveFromQueue(id) {
  const queue = (await scribeGetQueue()).filter((a) => a.id !== id);
  await scribeSetQueue(queue);
  return queue;
}

async function scribeFindInQueue(id) {
  const queue = await scribeGetQueue();
  return queue.find((a) => a.id === id) || null;
}

async function scribeIsQueued(url) {
  if (!url) return null;
  const queue = await scribeGetQueue();
  return queue.find((a) => a.url === url) || null;
}

async function scribeSetCurrent(article) {
  const item = Object.assign({}, article, { id: 'current', savedAt: Date.now() });
  await chrome.storage.local.set({ [SCRIBE_CURRENT_KEY]: item });
  return item;
}

async function scribeGetCurrent() {
  const data = await chrome.storage.local.get(SCRIBE_CURRENT_KEY);
  return data[SCRIBE_CURRENT_KEY] || null;
}

async function scribeGetPrefs() {
  const data = await chrome.storage.local.get(SCRIBE_PREFS_KEY);
  return Object.assign({ fontScale: 1 }, data[SCRIBE_PREFS_KEY] || {});
}

async function scribeSetPrefs(prefs) {
  await chrome.storage.local.set({ [SCRIBE_PREFS_KEY]: prefs });
}

function scribeFormatDate(ts) {
  if (!ts) return '';
  return new Date(ts).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}
