# Scribe It — Send to Kindle, beautifully

**One click turns a cluttered web article into a clean, beautifully typeset reading page — and lets you queue articles and export them as a Kindle-friendly PDF.**

I read long-form articles on a Kindle Scribe, but most web pages are hostile to reading: pop-ups, sidebars, related-story rails, auto-play chrome and five different fonts. Scribe It strips all of that away and gives you just the article, set in calm serif type on a warm paper background — then exports it as a PDF typeset the way an e-reader wants it: pure black text, generous margins, no UI chrome.

Built with plain HTML, CSS and JavaScript (Manifest V3). No frameworks, no build step, no API keys, no accounts, and no network calls of its own — the only thing it ever loads is the images that belong to the article itself. Everything (including your reading queue) stays on your own machine in Chrome's local storage.

## Features

- **Clean & preview** — from the toolbar popup, one click extracts the article out of the current page (headline, byline, source, date, word count and reading time included) and opens it in a calm reader view.
- **Kindle queue** — save articles as you browse; the popup shows a live count of what's waiting. The queue page lists everything with source, reading time and saved date, and lets you open, remove or clear items.
- **Kindle-friendly PDF export** — "Save as PDF for Kindle" uses a dedicated print stylesheet: pure black text on white, ~28 mm margins, no toolbars or links cluttering the page, sensible page breaks. Send the PDF to your Kindle and read in peace.
- **Print all as one PDF** — export the whole queue as a single bundled PDF, each article starting on a fresh page. One file, one Send-to-Kindle, an evening of reading.
- **Adjustable text size** — A− / A+ controls in the reader; your preference is remembered.
- **Graceful failure** — if a page isn't an article (a homepage, a checkout, a web app), Scribe It says so politely instead of producing garbage.
- **Private by design** — no analytics, no tracking, no external requests. Your queue never leaves your browser.

## How to install

1. Unzip `scribe-it-extension.zip` (or use the `scribe-it-extension` folder directly).
2. Open `chrome://extensions` in Chrome.
3. Turn on **Developer mode** (top-right toggle).
4. Click **Load unpacked** and select the `scribe-it-extension` folder.
5. Pin **Scribe It** from the extensions menu so it's one click away.

## How to use

1. Open any article — a news story, blog post, essay or newsletter piece.
2. Click the **Scribe It** toolbar icon.
   - **Clean & preview this article** opens the cleaned article in the reader view. From there you can change the text size, add it to the queue, or hit **Save as PDF for Kindle** (in the print dialog, choose "Save as PDF").
   - **Add to Kindle queue** extracts and saves the article without opening it — good when you're mid-browsing and collecting reads for later.
   - **Open queue (n)** opens the queue page: review what you've saved, remove anything you've lost interest in, and **Print all as one PDF** to bundle everything into a single file.
3. Send the resulting PDF to your Kindle (email it to your Kindle address, or use Send to Kindle) and read.

## How it works

- **Extraction (content script).** A compact readability-style algorithm scores every block on the page by paragraph length, punctuation density and link density; the highest-scoring block is the article. Scripts, navigation, sidebars, footers, forms, share/comment/related rails and tracking pixels are stripped, attributes are cleaned, image and link URLs are made absolute, and the headline, byline, site name and publish date are pulled from the page's metadata.
- **Reader & queue (extension pages).** The reader renders the cleaned HTML in a serif typeset layout. The queue is stored with `chrome.storage.local`; articles are deduplicated by URL.
- **PDF export.** Chrome's own print-to-PDF does the rendering — a `@media print` stylesheet restyles the same page to pure black on white with wide margins, so what you preview is what lands on the Kindle.

## Files

```
manifest.json     Manifest V3 definition
extractor.js      The readability-style article extractor (zero dependencies)
popup.html/js/css The toolbar popup
reader.html/js/css  The clean reading view (+ print stylesheet for the Kindle PDF)
queue.html/js/css   The Kindle queue page
printall.html/js/css  The "print the whole queue as one PDF" bundle view
storage.js        Shared queue/prefs helpers over chrome.storage.local
icons/            Book-and-pen icons (16/32/48/128)
```
