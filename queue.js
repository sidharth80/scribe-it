'use strict';

const listEl = document.getElementById('q-list');
const emptyEl = document.getElementById('empty');
const countEl = document.getElementById('q-count');
const btnPrintAll = document.getElementById('btn-print-all');
const btnClear = document.getElementById('btn-clear');

function render(queue) {
  countEl.textContent = queue.length;
  emptyEl.hidden = queue.length > 0;
  btnPrintAll.disabled = queue.length === 0;
  btnClear.disabled = queue.length === 0;
  listEl.innerHTML = '';

  queue.forEach((item) => {
    const li = document.createElement('li');
    li.className = 'q-item';

    const main = document.createElement('div');
    main.className = 'q-item-main';

    const h = document.createElement('h2');
    h.className = 'q-item-title';
    const link = document.createElement('a');
    link.href = chrome.runtime.getURL('reader.html?src=queue&id=' + encodeURIComponent(item.id));
    link.textContent = item.title;
    h.appendChild(link);

    const meta = document.createElement('p');
    meta.className = 'q-item-meta';
    const bits = [];
    if (item.siteName) bits.push(item.siteName);
    if (item.readingTime) bits.push(item.readingTime + ' min read');
    if (item.savedAt) bits.push('saved ' + scribeFormatDate(item.savedAt));
    meta.textContent = bits.join(' · ');

    main.appendChild(h);
    main.appendChild(meta);
    if (item.excerpt) {
      const ex = document.createElement('p');
      ex.className = 'q-item-excerpt';
      ex.textContent = item.excerpt;
      main.appendChild(ex);
    }

    const remove = document.createElement('button');
    remove.className = 'q-remove';
    remove.textContent = 'Remove';
    remove.addEventListener('click', async () => {
      const updated = await scribeRemoveFromQueue(item.id);
      render(updated);
    });

    li.appendChild(main);
    li.appendChild(remove);
    listEl.appendChild(li);
  });
}

async function init() {
  render(await scribeGetQueue());
}

btnPrintAll.addEventListener('click', () => {
  location.href = chrome.runtime.getURL('printall.html');
});
btnClear.addEventListener('click', async () => {
  if (confirm('Remove every article from your Kindle queue?')) {
    await scribeSetQueue([]);
    render([]);
  }
});

init();
