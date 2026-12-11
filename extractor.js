/*
 * Scribe It — article extractor.
 * A compact readability-style extractor with zero dependencies.
 * Works in a content-script context (defines window.__scribeExtractCurrent)
 * and in Node/jsdom for testing (module.exports).
 */
(function (global) {
  'use strict';

  var REMOVE_TAGS = {
    SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, IFRAME: 1, FORM: 1, BUTTON: 1,
    SELECT: 1, TEXTAREA: 1, INPUT: 1, NAV: 1, ASIDE: 1, FOOTER: 1,
    SVG: 1, VIDEO: 1, AUDIO: 1, OBJECT: 1, EMBED: 1, CANVAS: 1,
    LINK: 1, META: 1, TITLE: 1
  };

  // class/id fragments that almost always mean chrome, not content
  var JUNK_RE = /(^|[\s_-])(share|sharing|social|comments?|disqus|related|recommend\w*|newsletter|subscribe|signup|sign-up|popup|modal|cookie|promo\w*|sponsor\w*|advert\w*|ad-slot|banner|toolbar|breadcrumb|pagination|pager|author-box|byline-box|follow-us|also-read|read-next|trending|most-read)([\s_-]|$)/i;
  // structural furniture that is never article prose, whatever its length
  // (infoboxes, navboxes, "[edit]" section links, category bars, reference lists)
  var WIPE_RE = /(infobox|navbox|editsection|catlinks|printfooter|reflist|mw-references|hatnote|ambox)/i;
  var POSITIVE_RE = /(article|content|post|story|entry|main|text|body|prose)/i;
  var NEGATIVE_RE = /(nav|menu|sidebar|footer|header|widget|toolbar|breadcrumb)/i;

  function classIdString(el) {
    var s = '';
    if (el && el.getAttribute) {
      s = (el.getAttribute('class') || '') + ' ' + (el.getAttribute('id') || '');
    }
    return s;
  }

  function textLen(el) {
    return (el.textContent || '').replace(/\s+/g, ' ').trim().length;
  }

  function linkDensity(el) {
    var total = textLen(el);
    if (!total) return 0;
    var linkText = 0;
    var links = el.querySelectorAll ? el.querySelectorAll('a') : [];
    for (var i = 0; i < links.length; i++) linkText += textLen(links[i]);
    return linkText / total;
  }

  function baseScore(el) {
    var score = 0;
    var tag = el.tagName;
    if (tag === 'ARTICLE' || tag === 'MAIN') score += 6;
    else if (tag === 'SECTION') score += 3;
    else if (tag === 'DIV') score += 0;
    else score -= 2;
    var ci = classIdString(el);
    if (POSITIVE_RE.test(ci)) score += 4;
    if (NEGATIVE_RE.test(ci)) score -= 4;
    return score;
  }

  function findMainCandidate(doc) {
    var scores = new Map();
    function addScore(el, amount) {
      if (!el || el.nodeType !== 1) return;
      if (!scores.has(el)) scores.set(el, baseScore(el));
      scores.set(el, scores.get(el) + amount);
    }
    var paras = doc.querySelectorAll('p, pre, blockquote');
    for (var i = 0; i < paras.length; i++) {
      var p = paras[i];
      var len = textLen(p);
      if (len < 40) continue;
      var commas = (p.textContent.match(/,/g) || []).length;
      var s = 1 + Math.min(len / 100, 3) + Math.min(commas, 3) * 0.3;
      var parent = p.parentElement;
      addScore(parent, s);
      if (parent && parent.parentElement) addScore(parent.parentElement, s / 2);
    }
    var best = null, bestScore = 0;
    scores.forEach(function (score, el) {
      if (!el || el === doc.body || el === doc.documentElement) return;
      var adjusted = score * (1 - linkDensity(el));
      if (adjusted > bestScore) { bestScore = adjusted; best = el; }
    });
    if (best && textLen(best) >= 200) {
      // Climb: if the winner is one section of a much larger low-link-density
      // parent (e.g. one <section> of a long encyclopedia article), take the parent.
      var node = best;
      while (node.parentElement && node.parentElement !== doc.body &&
             node.parentElement !== doc.documentElement) {
        var parent = node.parentElement;
        var parentText = textLen(parent);
        var nodeText = textLen(node);
        if (parentText > nodeText * 1.6 && nodeText / parentText < 0.6 &&
            linkDensity(parent) < 0.3) {
          node = parent;
        } else break;
      }
      return node;
    }
    // Fallbacks: semantic containers, then body
    var semantic = doc.querySelector('article, main, [role="main"]');
    if (semantic && textLen(semantic) >= 200) return semantic;
    return doc.body || doc.documentElement;
  }

  function metaContent(doc, selectors) {
    for (var i = 0; i < selectors.length; i++) {
      var el = doc.querySelector(selectors[i]);
      if (el) {
        var v = el.getAttribute('content') || el.getAttribute('datetime') || el.textContent;
        if (v && v.trim()) return v.trim();
      }
    }
    return '';
  }

  function cleanTitle(rawTitle, doc) {
    var og = metaContent(doc, ['meta[property="og:title"]', 'meta[name="twitter:title"]']);
    var title = og || rawTitle || '';
    var h1 = doc.querySelector('h1');
    var h1Text = h1 ? h1.textContent.replace(/\s+/g, ' ').trim() : '';
    if (h1Text.length > 3) {
      if (!og) {
        title = h1Text;
      } else if (title.indexOf(h1Text) === 0 && title.length > h1Text.length) {
        // og:title sometimes drags a " - Site Name" suffix the <h1> doesn't have
        title = h1Text;
      }
    }
    // Strip " | Site Name" / " – Site Name" suffixes from <title> fallbacks
    if (!og && title) {
      var parts = title.split(/\s+[|»–—-]\s+/);
      if (parts.length > 1 && parts[0].length >= 12) title = parts[0];
    }
    return title.replace(/\s+/g, ' ').trim();
  }

  function resolveUrl(url, base) {
    if (!url) return '';
    try { return new URL(url, base).href; } catch (e) { return url; }
  }

  function cleanCandidate(candidate, doc) {
    var clone = candidate.cloneNode(true);
    var base = (doc.baseURI || (doc.location && doc.location.href) || '');

    // 1. Remove junk subtrees
    var all = clone.querySelectorAll('*');
    var toRemove = [];
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (REMOVE_TAGS[el.tagName]) { toRemove.push(el); continue; }
      if (WIPE_RE.test(classIdString(el))) { toRemove.push(el); continue; }
      if (el.tagName === 'SUP' && /reference/i.test(classIdString(el))) { toRemove.push(el); continue; }
      if (JUNK_RE.test(classIdString(el)) && textLen(el) < 1200) toRemove.push(el);
    }
    toRemove.forEach(function (el) { if (el.parentNode) el.parentNode.removeChild(el); });

    // 2. Strip attributes; absolutise URLs; drop tracking-pixel images
    var rest = clone.querySelectorAll('*');
    for (var j = 0; j < rest.length; j++) {
      var node = rest[j];
      if (node.tagName === 'IMG') {
        var src = node.getAttribute('src') || node.getAttribute('data-src') ||
                  node.getAttribute('data-lazy-src') || '';
        var w = parseInt(node.getAttribute('width') || '0', 10);
        var h = parseInt(node.getAttribute('height') || '0', 10);
        if (!src || src.indexOf('data:') === 0 || (w > 0 && w < 4) || (h > 0 && h < 4)) {
          if (node.parentNode) node.parentNode.removeChild(node);
          continue;
        }
        var alt = node.getAttribute('alt') || '';
        clearAttrs(node);
        node.setAttribute('src', resolveUrl(src, base));
        if (alt) node.setAttribute('alt', alt);
      } else if (node.tagName === 'A') {
        var href = node.getAttribute('href') || '';
        clearAttrs(node);
        if (href && href.charAt(0) !== '#') node.setAttribute('href', resolveUrl(href, base));
      } else {
        clearAttrs(node);
      }
    }

    // 3. Remove leftover empty / link-only husks
    var blocks = clone.querySelectorAll('div, span, section, figure, li');
    for (var k = blocks.length - 1; k >= 0; k--) {
      var b = blocks[k];
      if (!b.parentNode) continue;
      var hasImg = b.querySelector && b.querySelector('img');
      if (!hasImg && textLen(b) === 0) b.parentNode.removeChild(b);
    }
    var ps = clone.querySelectorAll('p');
    for (var m = ps.length - 1; m >= 0; m--) {
      if (textLen(ps[m]) === 0 && !(ps[m].querySelector && ps[m].querySelector('img'))) {
        if (ps[m].parentNode) ps[m].parentNode.removeChild(ps[m]);
      }
    }
    return clone;
  }

  function clearAttrs(el) {
    if (!el.attributes) return;
    var names = [];
    for (var i = 0; i < el.attributes.length; i++) names.push(el.attributes[i].name);
    names.forEach(function (n) { el.removeAttribute(n); });
  }

  function scribeExtract(doc) {
    try {
      if (!doc || !doc.body) {
        return { ok: false, reason: 'This page has no readable body content.' };
      }
      var candidate = findMainCandidate(doc);
      if (!candidate) {
        return { ok: false, reason: 'No article content could be found on this page.' };
      }
      var cleaned = cleanCandidate(candidate, doc);
      var plainText = (cleaned.textContent || '').replace(/\s+/g, ' ').trim();
      if (plainText.length < 200) {
        return {
          ok: false,
          reason: 'This page does not look like an article — very little readable text was found. Try a news story, blog post or essay page.'
        };
      }
      var words = plainText.split(/\s+/).filter(Boolean).length;
      var url = (doc.location && doc.location.href) || '';
      var siteName = metaContent(doc, ['meta[property="og:site_name"]']);
      if (!siteName && url) { try { siteName = new URL(url).hostname.replace(/^www\./, ''); } catch (e) { siteName = ''; } }
      var byline = metaContent(doc, [
        'meta[name="author"]', 'meta[property="article:author"]',
        '[rel="author"]', '.byline', '.author-name'
      ]);
      var datePublished = metaContent(doc, [
        'meta[property="article:published_time"]', 'meta[name="date"]', 'time[datetime]'
      ]);
      var displayDate = '';
      if (datePublished) {
        var d = new Date(datePublished);
        if (!isNaN(d.getTime())) {
          displayDate = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
        } else {
          displayDate = datePublished;
        }
      }
      return {
        ok: true,
        title: cleanTitle(doc.title, doc) || 'Untitled article',
        byline: byline,
        siteName: siteName,
        datePublished: displayDate,
        url: url,
        contentHTML: cleaned.innerHTML,
        excerpt: plainText.slice(0, 280),
        wordCount: words,
        readingTime: Math.max(1, Math.round(words / 200))
      };
    } catch (err) {
      return { ok: false, reason: 'Extraction failed on this page: ' + (err && err.message ? err.message : err) };
    }
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { scribeExtract: scribeExtract };
  }
  global.__scribeExtractCurrent = function () { return scribeExtract(global.document); };
  global.scribeExtract = scribeExtract;
})(typeof window !== 'undefined' ? window : globalThis);
