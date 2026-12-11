'use strict';

const bundleEl = document.getElementById('bundle');
const emptyEl = document.getElementById('empty');

function buildArticle(item, fontScale) {
  const article = document.createElement('article');
  article.className = 'bundle-article';

  const header = document.createElement('header');
  header.className = 'article-head';

  const h1 = document.createElement('h1');
  h1.textContent = item.title;
  header.appendChild(h1);

  const meta = document.createElement('p');
  meta.className = 'meta';
  const bits = [];
  if (item.siteName) bits.push(item.siteName);
  if (item.byline) bits.push(item.byline);
  if (item.datePublished) bits.push(item.datePublished);
  meta.textContent = bits.join(' · ');
  header.appendChild(meta);

  const stats = document.createElement('p');
  stats.className = 'meta stats';
  stats.textContent = item.wordCount.toLocaleString('en-IN') + ' words · ' + item.readingTime + ' min read';
  header.appendChild(stats);

  const hr = document.createElement('hr');
  hr.className = 'rule';
  header.appendChild(hr);
  article.appendChild(header);

  const body = document.createElement('div');
  body.className = 'article-body';
  body.style.fontSize = Math.round(18 * fontScale) + 'px';
  body.innerHTML = item.contentHTML;
  article.appendChild(body);

  return article;
}

async function init() {
  const queue = await scribeGetQueue();
  const prefs = await scribeGetPrefs();
  if (!queue.length) {
    emptyEl.hidden = false;
    return;
  }
  queue.forEach((item) => bundleEl.appendChild(buildArticle(item, prefs.fontScale || 1)));
}

document.getElementById('btn-print').addEventListener('click', () => window.print());
document.getElementById('btn-back').addEventListener('click', () => {
  location.href = chrome.runtime.getURL('queue.html');
});

init();
