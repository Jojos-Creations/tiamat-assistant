/**
 * The script the acting loop injects into a page to read its interactive surface (the "digest"), and the selector
 * for what counts as interactive. Kept apart from addons/assistant/main/electron/actuate.ts, which runs it, because it is a page-side
 * program written as a string and has grown to be most of that file.
 */

import { goalKeywords, goalText, MAX_DIGEST_ELEMENTS, MAX_GOAL_NAMED, MAX_OUTLINE, MAX_OUTLINE_TEXT } from '../../act/digest.js';
import { CONTROL_NAME_FNS } from './control-name.js';
import { MAX_PAGE_LINKS } from '../../act/digest-links.js';
import { TEXT_HOLDERS_FN } from './digest-page-fns.js';
import { EXCERPT_FN, FRESH_ATTR } from './digest-excerpt.js';
import { VISIBLE_TEXT_FN } from './digest-visible-text.js';

/** Interactive elements the digest considers — a reader's summary of the page's surface, not its markup. */
// Native controls, plus elements that declare a widget role: a tab strip, a custom checkbox or a menu item
// built from divs is as clickable as a button, so the model has to be able to see it.
/** Frame boxes reported per page, for the host's rule on which frames' text is kept. */
const MAX_FRAME_BOXES = 40;

/** Pictures and charts listed per page; a page of thumbnails is not all listed. */
const MAX_MEDIA = 25;

export const INTERACTIVE_SELECTOR =
  'a[href], button, input, select, textarea, summary, [contenteditable="true"], ' +
  ['button', 'link', 'tab', 'checkbox', 'radio', 'switch', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'combobox', 'treeitem', 'slider', 'spinbutton', 'searchbox', 'textbox']
    .map((r) => `[role="${r}"]`)
    .join(', ');

/** How long the page is watched for changes of its own before an action, at the least (markShownBeforeAction waits). */
export const CHURN_MIN_WATCH_MS = 1000;

/** How long ago, in ms, the page started watching for changes of its own; -1 when it is not watching. */
export const CHURN_AGE_SCRIPT = `(() => (window.__sbActChurnSince ? Date.now() - window.__sbActChurnSince : -1))()`;

/**
 * Page-side helper: starts watching for the page changing by itself, from a digest until the next action. A node whose
 * children change (a feed, a ticker that swaps its line) is noted; for a changed attribute or text, its parent is (a
 * carousel turns its slides by class or style, so the next slide sits beside the changed one). The body itself is
 * never noted, so for what comes and goes directly under it (a toast, a widget replaced whole) the kind of element is.
 */
const CHURN_WATCH_FN = `function sbWatchChurn() {
    if (window.__sbActChurnWatcher) window.__sbActChurnWatcher.disconnect();
    if (!document.body) return;
    const churn = new Set();
    const shapes = new Set();
    const note = (n) => {
      if (n && n.nodeType === 1 && n !== document.body && n !== document.documentElement && churn.size < 2000) churn.add(n);
    };
    window.__sbActChurnRecord = (records) => {
      for (const r of records) {
        if (r.type === 'childList') {
          note(r.target);
          if (r.target === document.body) for (const n of r.addedNodes) if (n.nodeType === 1) shapes.add(n.tagName + '.' + n.className);
        }
        else note(r.target.nodeType === 1 ? r.target.parentElement : r.target.parentElement && r.target.parentElement.parentElement);
      }
    };
    const watcher = new MutationObserver(window.__sbActChurnRecord);
    watcher.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
    window.__sbActChurn = churn;
    window.__sbActChurnShapes = shapes;
    window.__sbActChurnSince = Date.now();
    window.__sbActChurnWatcher = watcher;
  }`;

/**
 * Injected into the page. Tags every interactive element with a stable
 * `data-sb-ref` on first sight and leaves an already-tagged element's ref
 * alone — re-injecting (every turn) must never reassign refs, or apply.ts's
 * "ref exists in this turn's digest" check would spuriously fail on an
 * action proposed against a still-present element.
 *
 * Also descends into same-origin iframes (plans/records/act-loop-iframe-
 * digest.md): a human can see and use a control that only exists inside an
 * iframe, so it must not be structurally invisible to the model. Traversal
 * relies entirely on the browser's own same-origin policy rather than
 * building anything that bypasses it — `iframe.contentDocument` is `null`
 * for a cross-origin frame by spec, so `collectNodes` below simply stops
 * there, no try/catch bypass required. The `data-sb-ref` counter lives on
 * `window` (the TOP window only, never a per-iframe window), so every tag
 * minted anywhere in the tree — top document or nested iframe — still comes
 * from one shared sequence and refs stay globally unique.
 */
export function digestScriptFor(goal?: string, inlineExcerpt = true): string {
  return `(() => {
  ${inlineExcerpt ? VISIBLE_TEXT_FN + '\n  ' + EXCERPT_FN : ''}
  const GOAL_WORDS = ${JSON.stringify(goalKeywords(goal))};
  const GOAL_TEXT = ${JSON.stringify(goalText(goal))};
  if (!window.__sbActRefSeq) window.__sbActRefSeq = 0;
  function ref(el) {
    if (!el.hasAttribute('data-sb-ref')) {
      window.__sbActRefSeq += 1;
      el.setAttribute('data-sb-ref', 'e' + window.__sbActRefSeq);
    }
    return el.getAttribute('data-sb-ref');
  }
  ${CONTROL_NAME_FNS}
  // Whether a text-free element that is not a control has words worth a line: its own label or a picture's, or
  // class names that read as words. A build tool's class ("Icon P5N0m") names nothing a person would see.
  function saysSomething(el) {
    if (el.getAttribute('aria-label') || el.getAttribute('title') || el.querySelector('img, [role="img"][aria-label], svg title')) return pictureLabel(el) !== '';
    const words = pictureLabel(el).split(' ').filter((w) => /^[A-Za-z][a-z]+$/.test(w) && !/^(icon|icons|svg|img|image|wrapper|container|inner|outer|box)$/i.test(w));
    return words.length >= 2;
  }
  // Pictures and charts: what a person reads off them that the page's text never says. An image's alt text,
  // title and caption are not in the page's rendered text, and a chart drawn on a canvas or in a big SVG is
  // invisible to it, so each is listed with whatever words the page gives for it.
  const textOf = (node) => ((node && node.textContent) || '').trim().replace(/\\s+/g, ' ');
  const byIds = (el, attr) => {
    const root = el.getRootNode();
    return (el.getAttribute(attr) || '').split(/\\s+/).map((id) => (id && root.getElementById ? textOf(root.getElementById(id)) : '')).filter(Boolean).join(' ');
  };
  // A figure's caption, or failing that a neighbouring element whose class says it is one.
  function captionOf(el) {
    const figure = el.closest('figure');
    const cap = figure && figure.querySelector('figcaption');
    if (cap && textOf(cap)) return textOf(cap).slice(0, 200);
    let box = el;
    for (let i = 0; i < 3 && box && box.parentElement; i += 1, box = box.parentElement) {
      for (const sib of box.parentElement.children) {
        const cls = typeof sib.className === 'string' ? sib.className : '';
        if (sib !== box && /caption|credit|legend|subtitle/i.test(cls) && textOf(sib) && textOf(sib).length < 300) return textOf(sib).slice(0, 200);
      }
    }
    return '';
  }
  // The first rows of a table that sits with the chart, the data behind it.
  function tableNear(el) {
    // Only a table that plainly belongs to this chart: its figure, or a small wrapper that holds just it.
    // A wrapper that holds the whole page (or a dozen pictures) would hand it the page's first table.
    const wrapper = el.parentElement;
    const own = el.closest('figure') || (wrapper && !/^(BODY|HTML|MAIN)$/.test(wrapper.tagName) && wrapper.querySelectorAll('canvas, svg, img').length <= 2 ? wrapper : null);
    const table = own && own.querySelector('table');
    if (!table) return '';
    const rows = Array.from(table.rows).slice(0, 4).map((r) => Array.from(r.cells).map(textOf).filter(Boolean).join(' | '));
    return rows.filter(Boolean).join(' ; ');
  }
  function mediaKind(el) {
    const tag = el.tagName.toLowerCase();
    if (tag === 'canvas') return 'chart';
    if (tag === 'svg') return el.parentElement && el.parentElement.closest('svg') ? '' : 'chart';
    return tag === 'img' ? 'image' : '';
  }
  function chartName(el) {
    const title = el.querySelector(':scope > title');
    return (el.getAttribute('aria-label') || byIds(el, 'aria-labelledby') || textOf(title) || el.getAttribute('title') || captionOf(el) || '').trim();
  }
  // The words on a chart: its description, the labels and numbers drawn into an SVG, a canvas's fallback
  // content, and the table beside it.
  function chartData(el) {
    const parts = [];
    const desc = el.getAttribute('aria-description') || byIds(el, 'aria-describedby') || textOf(el.querySelector(':scope > desc'));
    if (desc) parts.push(desc);
    if (el.tagName.toLowerCase() === 'svg') {
      const seen = new Set();
      for (const t of el.querySelectorAll('text')) {
        const w = textOf(t);
        if (w && !seen.has(w)) seen.add(w);
        if (seen.size >= 40) break;
      }
      if (seen.size) parts.push('text: ' + Array.from(seen).join(' | '));
    } else {
      const fallback = textOf(el);
      if (fallback) parts.push(fallback);
    }
    const caption = captionOf(el);
    if (caption && caption !== chartName(el)) parts.push(caption);
    const table = tableNear(el);
    if (table) parts.push('table: ' + table);
    return parts.join(' -- ').slice(0, 480);
  }
  // A clickable wrapper that is not a link the digest lists already (an anchor without href, an onclick div):
  // its own label, or the words in it.
  function holderLabel(el) {
    const holder = el.closest('a, [onclick], [role="link"], [role="button"]');
    if (!holder) return '';
    const own = (holder.getAttribute('aria-label') || holder.getAttribute('title') || '').trim();
    if (own) return own;
    const text = plainText(holder);
    return text.length <= 140 ? text : '';
  }
  // An image's words, and whether they are the picture's own. Its own: alt, the label attributes, what describes
  // it, a caption. Otherwise a guess from around it, always real text off the page and never made up: the file name, the
  // link it is wrapped in, its card's heading or text. Nothing at all means it is not listed.
  function imageLabel(el) {
    const clean = (t) => (t || '').trim().replace(/\\s+/g, ' ').slice(0, 160);
    const own = clean(el.getAttribute('alt') || el.getAttribute('aria-label') || byIds(el, 'aria-labelledby') || el.getAttribute('title') || byIds(el, 'aria-describedby') || captionOf(el));
    if (own) return { name: own, weak: false };
    const guess = clean(fileWords(el) || holderLabel(el) || cardLabel(el));
    return { name: guess, weak: guess !== '' };
  }
  function imageName(el) {
    return imageLabel(el).name;
  }
  // Big enough to be content rather than an icon, on or below the screen (what scrolled past is not listed),
  // not inside a control that already names it, and not past the cap: a page of thumbnails is not all listed.
  let mediaListed = 0;
  function isMedia(el) {
    const kind = mediaKind(el);
    if (!kind || mediaListed >= ${MAX_MEDIA}) return false;
    if (el.closest(${JSON.stringify(INTERACTIVE_SELECTOR)})) return false;
    const r = el.getBoundingClientRect();
    if (r.bottom < 0 || r.width < 60 || r.height < 40 || (kind === 'chart' && r.width * r.height < 10000)) return false;
    if (!isVisible(el)) return false;
    if (kind === 'image' && !imageName(el)) return false;
    // A small chart with no words at all tells the model nothing; a big one is worth saying it cannot be read.
    if (kind === 'chart' && r.width * r.height < 40000 && !chartName(el) && !chartData(el)) return false;
    mediaListed += 1;
    return true;
  }
  // A visible element that shows something but has no text and no control inside it, taken at its
  // outermost such ancestor (the rating, not each star). Listed with the controls, in page order.
  function isPicture(el) {
    if (/^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT|BR|HR|IFRAME|HTML|HEAD|BODY)$/.test(el.tagName)) return false;
    if ((el.textContent || '').trim()) return false;
    const parent = el.parentElement;
    if (!parent || !(parent.textContent || '').trim()) return false;
    if (el.querySelector(${JSON.stringify(INTERACTIVE_SELECTOR)})) return false;
    if (!isVisible(el)) return false;
    if (!el.getAttribute('aria-label') && !el.getAttribute('title') && !drawsSomething(el)) return false;
    return saysSomething(el);
  }
  // A div or span the page made clickable without a role: it takes keyboard focus, has an onclick, or the page gave it
  // a pointing-hand cursor of its own (a footer column heading whose script opens its list). Only small ones with text
  // of their own and no control inside, so a focusable dialog or page wrapper is not listed as one big button.
  function isClickable(el) {
    if (el.matches(${JSON.stringify(INTERACTIVE_SELECTOR)})) return false;
    const focusable = el.hasAttribute('tabindex') && !(el.getAttribute('tabindex') || '').startsWith('-');
    // An anchor with no href, or one a script handles by data attribute (a calendar's next-month arrow), is a button in all but name.
    const scripted = (el.tagName === 'A' && !el.hasAttribute('href') && !el.hasAttribute('name')) || el.hasAttribute('data-handler') || /(^|\\s)click(\\s|$)/.test(el.getAttribute('data-event') || '');
    if (!focusable && !el.hasAttribute('onclick') && !scripted && !dragKind(el) && !ownPointer(el)) return false;
    const text = (el.textContent || '').trim();
    if (!text || text.length > 120) return false;
    if (el.querySelector(${JSON.stringify(INTERACTIVE_SELECTOR)})) return false;
    return isVisible(el);
  }
  // A box a script lets the reader drag, drop onto or reorder (jQuery UI and the like): no role, no tabindex, no onclick, so
  // nothing else lists it. 'draggable' is a thing to pick up, 'dropzone' a place to put one down. The class words are exact
  // tokens, never substrings; the grab or move cursor must be the element's own (text inside a draggable box inherits it).
  function dragKind(el) {
    if (/^(HTML|BODY|LABEL|OPTION)$/.test(el.tagName)) return '';
    const classes = (typeof el.className === 'string' ? el.className : '').toLowerCase().split(/\\s+/);
    if (el.getAttribute('aria-dropeffect') && el.getAttribute('aria-dropeffect') !== 'none') return 'dropzone';
    if (el.hasAttribute('dropzone') || classes.some((c) => c === 'ui-droppable' || c === 'dropzone' || c === 'drop-zone')) return 'dropzone';
    if (el.getAttribute('draggable') === 'true' || el.getAttribute('aria-grabbed') === 'true' || el.getAttribute('aria-grabbed') === 'false') return 'draggable';
    // A sortable list is its items, not the list around them: the container is only listed when it has none of its own to show.
    if (classes.includes('ui-draggable') || classes.includes('ui-sortable-handle')) return 'draggable';
    if (classes.includes('ui-sortable') && !el.querySelector('.ui-sortable-handle, .ui-draggable, [draggable="true"], [aria-grabbed]')) return 'draggable';
    const cursor = getComputedStyle(el).cursor;
    if (/^(move|grab|grabbing|all-scroll)$/.test(cursor)) {
      const parent = el.parentElement;
      if (!parent || getComputedStyle(parent).cursor !== cursor) return 'draggable';
    }
    return '';
  }
  // The pointing hand set on this element itself, not inherited: the text inside a link or a clickable box shows the
  // hand too, and is the same control. Nothing inside a control or an onclick holder, and no label (its own control
  // is listed already).
  function ownPointer(el) {
    if (/^(HTML|BODY|LABEL|OPTION)$/.test(el.tagName)) return false;
    if (getComputedStyle(el).cursor !== 'pointer') return false;
    const parent = el.parentElement;
    if (parent && getComputedStyle(parent).cursor === 'pointer') return false;
    return !(parent && parent.closest(${JSON.stringify(INTERACTIVE_SELECTOR + ', [onclick], label')}));
  }
  // Whether a text-free element puts anything on screen: an image, an icon-font glyph, a background
  // picture. A spacer row or an empty layout box draws nothing, so its class words would only be noise.
  function drawsSomething(el) {
    return [el, ...Array.from(el.querySelectorAll('*')).slice(0, 50)].some((x) => {
      if (/^(img|svg|canvas|picture|video)$/i.test(x.tagName) || x.getAttribute('role') === 'img') return true;
      const style = getComputedStyle(x);
      if (style.backgroundImage && style.backgroundImage !== 'none') return true;
      return ['::before', '::after'].some((p) => !/^(none|normal|"")?$/.test(getComputedStyle(x, p).content));
    });
  }
  function role(el) {
    const explicit = el.getAttribute('role');
    if (explicit) return explicit;
    const tag = el.tagName.toLowerCase();
    if (tag === 'a') return 'link';
    if (tag === 'select') return 'select';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'button') return 'button';
    if (tag === 'input') {
      const t = (el.getAttribute('type') || 'text').toLowerCase();
      if (t === 'submit' || t === 'button' || t === 'image' || t === 'reset') return 'button';
      if (t === 'checkbox') return 'checkbox';
      if (t === 'radio') return 'radio';
      return 'textbox';
    }
    return tag;
  }
  // What a person sees about a control besides its name: ticked or not, the selected tab, an open menu.
  function stateOf(el) {
    const words = [];
    if (el.matches('input[type=checkbox], input[type=radio]')) words.push(el.indeterminate ? 'mixed' : el.checked ? 'checked' : 'unchecked');
    else if (el.hasAttribute('aria-checked')) {
      const v = el.getAttribute('aria-checked');
      words.push(v === 'true' ? 'checked' : v === 'mixed' ? 'mixed' : 'unchecked');
    }
    if (el.getAttribute('aria-selected') === 'true') words.push('selected');
    if (el.getAttribute('aria-pressed') === 'true') words.push('pressed');
    if (el.hasAttribute('aria-expanded')) words.push(el.getAttribute('aria-expanded') === 'true' ? 'expanded' : 'collapsed');
    if (el.tagName === 'SUMMARY' && el.parentElement && el.parentElement.tagName === 'DETAILS') words.push(el.parentElement.open ? 'expanded' : 'collapsed');
    const current = el.getAttribute('aria-current');
    if (current && current !== 'false') words.push('current');
    return words.join(' ');
  }
  function isVisible(el) {
    if (el.offsetParent === null && getComputedStyle(el).position !== 'fixed') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }
  // Same-origin-only by construction: a cross-origin iframe's
  // contentDocument is null per spec, so this silently stops at the
  // boundary rather than attempting to reach across it.
  // Open shadow roots too: a web component's buttons and links are on screen like any others, but
  // querySelectorAll stops at the shadow boundary. Closed roots stay closed, as the page intends.
  function collectNodes(doc) {
    const nodes = [];
    const frames = [];
    const visit = (root) => {
      for (const el of root.querySelectorAll('*')) {
        if (el.matches(${JSON.stringify(INTERACTIVE_SELECTOR)}) || isMedia(el) || isPicture(el) || isClickable(el)) nodes.push(el);
        if (el.tagName === 'IFRAME') frames.push(el);
        if (el.shadowRoot) visit(el.shadowRoot);
      }
    };
    visit(doc);
    for (const frame of frames) {
      let innerDoc = null;
      try {
        innerDoc = frame.contentDocument;
      } catch {
        innerDoc = null;
      }
      if (innerDoc) nodes.push(...collectNodes(innerDoc));
    }
    return nodes;
  }
  const nodes = collectNodes(document);
  // A long page has more than the cap: start the window at the first element not scrolled past,
  // so scrolling down brings later links into the digest. Short of the cap, back-fill from above.
  // A fixed or sticky header is on screen wherever the page is scrolled, so it says nothing about how far down the
  // reader is: the window starts at the first element in the page's flow, else (a page drawn whole in a fixed shell) at
  // the first one at all.
  const inStuckLayer = (el) => {
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      const p = getComputedStyle(n).position;
      if (p === 'fixed' || p === 'sticky') return true;
    }
    return false;
  };
  // Only the top document is searched: an iframe's elements are measured in its own frame and follow the document in the
  // list, so one of them is never where the reader is.
  const inTop = (el) => el.ownerDocument === document;
  let start = nodes.findIndex((el) => inTop(el) && el.getBoundingClientRect().bottom > 0 && !inStuckLayer(el));
  if (start < 0) start = nodes.findIndex((el) => el.getBoundingClientRect().bottom > 0);
  if (start < 0) start = nodes.length;
  // A control the person can use right now must be listed even when the window above does not reach it: a long page's
  // search box that a click has just opened sits at the end of the document, though it is drawn at the top of the screen.
  // Text-entry fields and controls in a dialog or a fixed or sticky layer that are drawn on screen are taken first (the
  // links of a menu that is boxed but not drawn are not).
  const isEntry = (el) => el.matches('input:not([type=checkbox]):not([type=radio]):not([type=hidden]):not([type=submit]):not([type=button]):not([type=image]), textarea, select, [contenteditable="true"], [role="searchbox"], [role="textbox"], [role="combobox"]');
  const onScreen = (el) => {
    if (el.ownerDocument !== document) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth && isVisible(el);
  };
  // Whether a node is the control or inside it in the flat tree: a slotted label belongs to the button whose slot it fills.
  const within = (el, node) => {
    for (let n = node; n; n = n.assignedSlot || (n.nodeType === 11 ? n.host : n.parentNode)) if (n === el) return true;
    return false;
  };
  // Whether something of the control is drawn where it is, tested at the centre of the first of its boxes that has area
  // inside the screen (a link around a block has an empty first box): 2 when the topmost thing there is the control or
  // part of it, 1 when something else covers it, 0 when a point inside its visible part does not reach it at all.
  const painted = (el) => {
    let l = 0; let rt = 0; let t = 0; let bt = 0;
    for (const r of el.getClientRects()) {
      l = Math.max(r.left, 0); rt = Math.min(r.right, innerWidth); t = Math.max(r.top, 0); bt = Math.min(r.bottom, innerHeight);
      if (rt > l && bt > t) break;
    }
    if (rt <= l || bt <= t) return 0;
    const hits = el.getRootNode().elementsFromPoint((l + rt) / 2, (t + bt) / 2);
    if (hits.length && within(el, hits[0])) return 2;
    return hits.some((h) => within(el, h)) ? 1 : 0;
  };
  const inLayer = (el) => {
    if (el.closest('dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]')) return true;
    for (let n = el; n && n.nodeType === 1 && n !== document.body; n = n.parentElement) {
      const p = getComputedStyle(n).position;
      if (p === 'fixed' || p === 'sticky') return true;
    }
    return false;
  };
  // Then what is drawn, from the screen down and, near the end of the page, back up above it; then what is hidden (the
  // links of a closed menu or footer section), nearest the screen first. A closed section's links would otherwise use up
  // the window before the next section's opener is reached: a footer of closed sections, each of a hundred links.
  // checkVisibility, not a box: the links of a closed details element still have one, laid out on demand. Ranked 0 for
  // a drawn control (or text a script or the keyboard reaches), 1 for drawn text that only shows the pointing hand,
  // 2 for hidden: a page that gives the hand to hundreds of text tiles must not push its links out of the window.
  const rankOf = (el) => {
    if (!el.checkVisibility({ visibilityProperty: true })) return 2;
    const tab = el.getAttribute('tabindex');
    const handOnly = !el.matches(${JSON.stringify(INTERACTIVE_SELECTOR)}) && !el.hasAttribute('onclick') && !(tab !== null && !tab.startsWith('-')) && !isMedia(el) && !isPicture(el);
    return handOnly ? 1 : 0;
  };
  const mustKeep = new Set();
  let chosen = nodes;
  if (nodes.length > ${MAX_DIGEST_ELEMENTS}) {
    const drawn = nodes.filter((el) => el.matches(${JSON.stringify(INTERACTIVE_SELECTOR)}) && onScreen(el) && el.checkVisibility({ visibilityProperty: true, opacityProperty: true }));
    const level = new Map(drawn.map((el) => [el, painted(el)]));
    // What can be seen on screen first, page or layer. When that alone is more than the list holds, the layers keep half
    // the places at least and every place the page's own controls on screen leave over, so that they cannot take every
    // place from the page. What a layer covers follows, and content off screen after that.
    const usable = drawn.filter((el) => level.get(el) === 2);
    const covered = drawn.filter((el) => level.get(el) === 1);
    const entries = usable.filter(isEntry);
    const layers = usable.filter((el) => !isEntry(el) && inLayer(el));
    const pageOnScreen = usable.filter((el) => !isEntry(el) && !inLayer(el));
    const extras = [...entries, ...layers.slice(0, Math.max(${MAX_DIGEST_ELEMENTS} / 2, ${MAX_DIGEST_ELEMENTS} - entries.length - pageOnScreen.length)), ...pageOnScreen, ...covered].slice(0, ${MAX_DIGEST_ELEMENTS});
    const take = new Set(extras);
    const rank = nodes.map(rankOf);
    const fill = (from, to, step, want) => {
      for (let i = from; i !== to && take.size < ${MAX_DIGEST_ELEMENTS}; i += step) if (rank[i] === want) take.add(nodes[i]);
    };
    for (const want of [0, 1, 2]) {
      fill(start, nodes.length, 1, want);
      fill(start - 1, -1, -1, want);
    }
    chosen = nodes.filter((el) => take.has(el));
  }
  // A control the goal names is listed wherever it sits: the footer menu's "Company" on a page longer than the window,
  // or a tab further down. It counts as named when its whole name, three characters or more, appears in the goal as
  // words (not inside a longer word; scripts written without spaces have no word edges to check). One control per
  // name, longest names first, so "Company info" wins over "Info" and a page's ten "More" links pin one. Room is made
  // by dropping controls that are off the screen, last first, and a hidden one keeps a slot for the opener its section
  // needs (added below), so neither an on-screen control nor that opener is pushed out of the list.
  const isWordChar = (c) => !!c && /[\\p{L}\\p{N}]/u.test(c) && !/[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}\\p{Script=Thai}]/u.test(c);
  // The name of a control the goal names (whole name, three characters or more, as words), else ''.
  const goalNameOf = (el) => {
    if (!GOAL_TEXT || el.ownerDocument !== document || !el.matches(${JSON.stringify(INTERACTIVE_SELECTOR)})) return '';
    let name = '';
    try { name = accessibleName(el).toLowerCase().replace(/[\\u201c\\u201d]/g, '"').replace(/\\s+/g, ' ').trim(); } catch { name = ''; }
    if (name.length < 3 || name.length > 80) return '';
    for (let at = GOAL_TEXT.indexOf(name); at >= 0; at = GOAL_TEXT.indexOf(name, at + 1)) {
      if (!isWordChar(GOAL_TEXT[at - 1]) && !isWordChar(GOAL_TEXT[at + name.length])) return name;
    }
    return '';
  };
  // A control the goal names keeps its place when a frame's controls take some, whether or not the window had to be cut.
  if (GOAL_TEXT) for (const el of chosen) if (goalNameOf(el)) mustKeep.add(el);
  if (GOAL_TEXT && nodes.length > chosen.length) {
    const inWindow = new Set(chosen);
    const named = [];
    const seenNames = new Set();
    for (const el of nodes) {
      if (inWindow.has(el)) continue;
      const name = goalNameOf(el);
      if (!name || seenNames.has(name)) continue;
      seenNames.add(name);
      named.push({ el, len: name.length });
    }
    named.sort((a, b) => b.len - a.len);
    const pinned = named.slice(0, ${MAX_GOAL_NAMED}).map((n) => n.el);
    for (const el of pinned) mustKeep.add(el);
    if (pinned.length) {
      const slots = pinned.reduce((n, el) => n + (isVisible(el) ? 1 : 2), 0);
      let free = ${MAX_DIGEST_ELEMENTS} - chosen.length;
      const drop = new Set();
      // Off-screen controls go first, and among them the hidden ones before those drawn below the fold, the order the
      // window above filled in reverse: visible controls are the last to lose their place.
      const isDrawn = (el) => el.checkVisibility({ visibilityProperty: true });
      for (let i = chosen.length - 1; i >= 0 && free + drop.size < slots; i -= 1) if (!onScreen(chosen[i]) && !isDrawn(chosen[i])) drop.add(chosen[i]);
      for (let i = chosen.length - 1; i >= 0 && free + drop.size < slots; i -= 1) if (!onScreen(chosen[i])) drop.add(chosen[i]);
      for (let i = chosen.length - 1; i >= 0 && free + drop.size < slots; i -= 1) drop.add(chosen[i]);
      chosen = [...chosen.filter((el) => !drop.has(el)), ...pinned];
    }
  }
  // A control that a collapsed section hides: the control that opens that section (a menu button, a search toggle).
  const revealFor = new Map();
  function togglerOf(el) {
    try {
      let hid = null;
      for (let n = el; n && n.nodeType === 1; n = n.parentElement || (n.getRootNode() && n.getRootNode().host) || null) {
        if (n.hidden || getComputedStyle(n).display === 'none') hid = n;
      }
      if (!hid) {
        const closed = el.closest('details:not([open])');
        const summary = closed && closed.querySelector(':scope > summary');
        return summary && summary !== el && !summary.contains(el) && isVisible(summary) ? summary : null;
      }
      const id = hid.id;
      for (const c of document.querySelectorAll('[aria-controls], [data-bs-target], [data-target], [popovertarget], [commandfor], a[href^="#"]')) {
        if (c === el || hid.contains(c) || !isVisible(c)) continue;
        const controls = (c.getAttribute('aria-controls') || '').split(/\\s+/);
        if (id && (controls.includes(id) || c.getAttribute('popovertarget') === id || c.getAttribute('commandfor') === id || c.getAttribute('href') === '#' + id)) return c;
        for (const attr of ['data-bs-target', 'data-target']) {
          const v = c.getAttribute(attr);
          if (v && v !== '#') {
            let hit = false;
            try { hit = hid.matches(v); } catch { hit = false; }
            if (hit) return c;
          }
        }
      }
    } catch { /* an odd page: no hint */ }
    return null;
  }
  const hiddenInWindow = chosen.filter((el) => el.ownerDocument === document && !isVisible(el)).slice(0, 80);
  for (const el of hiddenInWindow) {
    const t = togglerOf(el);
    if (t) revealFor.set(el, t);
  }
  const chosenSet = new Set(chosen);
  for (const t of new Set(revealFor.values())) if (!chosenSet.has(t) && chosenSet.size < ${MAX_DIGEST_ELEMENTS} + 10) { chosen.push(t); chosenSet.add(t); }
  // The heading each element sits under, so "1. Spain begins..." reads as the first of Most Read rather
  // than of whatever ranked block came before. Headings in document order; an element takes the last one
  // that precedes it (elements inside shadow roots or frames compare as unrelated and get none).
  const headings = Array.from(document.querySelectorAll('h1, h2, h3, h4, h5, h6, [role="heading"]'))
    .filter((h) => isVisible(h) && (h.textContent || '').trim());
  // A heading inside a link is that card's own title, not the heading of the links after it.
  const heads = headings.filter((h) => !h.closest('a[href], button'));
  function sectionOf(el) {
    let lo = 0;
    let hi = heads.length - 1;
    let found = null;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const pos = heads[mid].compareDocumentPosition(el);
      if (pos & Node.DOCUMENT_POSITION_DISCONNECTED) return '';
      if (pos & (Node.DOCUMENT_POSITION_FOLLOWING | Node.DOCUMENT_POSITION_CONTAINED_BY)) {
        found = heads[mid];
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return found ? found.textContent.trim().replace(/\\s+/g, ' ').slice(0, 80) : '';
  }
  // Where a control stands when the list must lose some to make room for a frame's: lower stays. The controls a goal names
  // and the openers of hidden ones first; then the rest by rank and by distance from the screen, so a control drawn on
  // screen goes after every one that is not.
  const openers = new Set(revealFor.values());
  const keepOf = (el) => {
    if (mustKeep.has(el) || openers.has(el)) return 0;
    if (el.ownerDocument !== document) return (rankOf(el) + 1) * 100000 + 99999;
    const r = el.getBoundingClientRect();
    const away = Math.max(0, -r.bottom, r.top - innerHeight, -r.right, r.left - innerWidth);
    return (rankOf(el) + 1) * 100000 + Math.min(Math.round(away), 99998);
  };
  const elements = chosen.map((el) => {
    const out = {
      ref: ref(el),
      role: el.matches(${JSON.stringify(INTERACTIVE_SELECTOR)}) ? role(el) : mediaKind(el) || el.getAttribute('role') || ((el.textContent || '').trim() ? dragKind(el) || 'clickable' : 'graphic'),
      name: mediaKind(el) === 'image' ? imageName(el) : mediaKind(el) ? chartName(el) || 'unlabelled ' + el.tagName.toLowerCase() : accessibleName(el),
      visible: isVisible(el),
      enabled: !el.disabled && el.getAttribute('aria-disabled') !== 'true',
      keep: keepOf(el),
    };
    if (el.tagName === 'A' && el.href) out.href = String(el.href);
    // A picture or chart the page gave no words for: the model can ask to look at it.
    if (mediaKind(el) === 'image' && imageLabel(el).weak) out.unlabelled = true;
    if (mediaKind(el) === 'chart' && !chartName(el) && !chartData(el)) out.unlabelled = true;
    // A thumbnail wrapped in a link (a chart or diagram that opens its file page) can only be looked at through the link.
    if (!mediaKind(el) && /^(link|button)$/.test(out.role) && !(el.textContent || '').trim()) {
      const pics = el.querySelectorAll('img');
      const box = pics.length === 1 ? pics[0].getBoundingClientRect() : null;
      if (box && box.width >= 64 && box.height >= 64) out.picture = true;
    }
    if ('value' in el && el.value !== undefined && el.value !== '') out.value = String(el.value);
    // A chart's words, or an image's caption when it is not already the name.
    if (mediaKind(el) === 'chart') {
      const data = chartData(el);
      if (data) out.value = data;
    } else if (mediaKind(el) === 'image') {
      const caption = captionOf(el);
      if (caption && caption !== out.name) out.value = caption;
    }
    // A select shows the chosen option's text, not its value code; a checkbox's value is "on" either way.
    if (el.tagName === 'SELECT' && el.selectedOptions && el.selectedOptions[0]) out.value = el.selectedOptions[0].text.trim();
    const section = sectionOf(el);
    if (section) out.section = section;
    const opener = revealFor.get(el);
    if (opener) {
      const openerName = accessibleName(opener);
      out.reveal = 'ref ' + ref(opener) + (openerName ? ' (' + JSON.stringify(openerName.slice(0, 40)) + ')' : '');
    }
    const state = stateOf(el);
    if (state) {
      out.state = state;
      if (el.matches('input[type=checkbox], input[type=radio]')) delete out.value;
    }
    const type = (el.getAttribute('type') || '').toLowerCase();
    const autocomplete = (el.getAttribute('autocomplete') || '').toLowerCase();
    if (type === 'password' || autocomplete.startsWith('cc-') || autocomplete === 'one-time-code') out.secret = true;
    return out;
  });
  // Text in elements the last action brought onto the page (executeAction notes what was drawn first,
  // SHOWN_BEFORE_ACTION_SCRIPT). A menu drawn over the page or a panel moved to the end of the document is on screen
  // but far from the screen's place in the text. Whole new elements only, never text rewritten in place, and nothing
  // inside a part of the page that changed by itself between this read and the action (a ticker, a rotating carousel,
  // a live feed: CHURN_WATCH_FN below records them). Said once, then forgotten. Nothing when most of what was there is gone (a new view), however much an action opened.
  // They are only marked here: the excerpt step reads their visible text, so a hidden one is never in it.
  for (const stale of document.querySelectorAll(${JSON.stringify('[' + FRESH_ATTR + ']')})) stale.removeAttribute(${JSON.stringify(FRESH_ATTR)});
  (() => {
    ${TEXT_HOLDERS_FN}
    const before = window.__sbActShownBefore;
    window.__sbActShownBefore = null;
    if (!(before instanceof Map) || !before.size) return;
    const unsteady = window.__sbActUnsteady instanceof Set ? window.__sbActUnsteady : new Set();
    const shapes = window.__sbActUnsteadyShapes instanceof Set ? window.__sbActUnsteadyShapes : new Set();
    const bodyKids = window.__sbActBodyKids instanceof Set ? window.__sbActBodyKids : new Set();
    const now = sbTextHolders();
    // An element that took the place of one of its kind (a price re-rendered whole) is the old text in a new node.
    const swapped = new Set();
    for (const [el, parent] of before) if (parent && !now.has(el)) swapped.add(el.tagName + ' ' + (parent.__sbActKey || (parent.__sbActKey = Math.random())));
    const added = new Set();
    for (const el of now) {
      if (before.has(el)) continue;
      const parent = el.parentElement;
      if (parent && parent.__sbActKey && swapped.has(el.tagName + ' ' + parent.__sbActKey)) continue;
      let churned = false;
      let top = el;
      for (let up = el; up && !churned; up = up.parentElement) {
        churned = unsteady.has(up);
        if (up.parentElement === document.body) top = up;
      }
      // The kind of a body child only stands for churn when that child is itself new since the mark.
      const newTop = top.parentElement === document.body && !bodyKids.has(top);
      if (!churned && !(newTop && shapes.has(top.tagName + '.' + top.className))) added.add(el);
    }
    if (!added.size || [...before.keys()].filter((el) => !now.has(el)).length > before.size / 2) return;
    for (const el of added) {
      let nested = false;
      for (let up = el.parentElement; up && !nested; up = up.parentElement) nested = added.has(up);
      if (!nested) el.setAttribute(${JSON.stringify(FRESH_ATTR)}, '1');
    }
  })();
  ${CHURN_WATCH_FN}
  sbWatchChurn();
  const outline = headings.slice(0, ${MAX_OUTLINE}).map((h) => h.textContent.trim().replace(/\\s+/g, ' ').slice(0, ${MAX_OUTLINE_TEXT}));
  // How many of the page's controls the window left out, so the list can say it is not the whole page.
  const omitted = nodes.filter((el) => !chosenSet.has(el)).length;
  // Every link, not only the listed ones: the address check lets the run open any of them, and the model never sees this list.
  const links = [...new Set(Array.from(document.links, (a) => String(a.href)).filter((h) => h.startsWith('https:') || h.startsWith('http:')))].slice(0, ${MAX_PAGE_LINKS});
  // The boxes the page gives its frames, so the host can tell a frame that is most of the page from a small one.
  const frameBoxes = Array.from(document.querySelectorAll('iframe, frame')).slice(0, ${MAX_FRAME_BOXES}).map((f) => {
    const r = f.getBoundingClientRect();
    return { src: String(f.src || ''), w: Math.round(r.width), h: Math.round(r.height) };
  });
  const parts = ${inlineExcerpt ? 'sbExcerptParts(GOAL_WORDS)' : 'null'};
  return JSON.stringify({ url: location.href, title: document.title || '', parts, outline, elements, omitted, links, frameBoxes, viewport: [innerWidth, innerHeight] });
})();`;
}

/** The goal-blind digest script: what every frame and every caller without a goal gets. */
export const DIGEST_SCRIPT = digestScriptFor();

/**
 * Notes which elements show text before an action, so the next digest can say what the action brought onto the page,
 * and takes the parts of the page that changed by themselves since the last read (sbWatchChurn), so their churn is
 * not taken for it. markShownBeforeAction first lets the watch run CHURN_MIN_WATCH_MS, so a page that changes on a
 * timer has had the chance to show it.
 */
export const SHOWN_BEFORE_ACTION_SCRIPT = `(() => {
  ${TEXT_HOLDERS_FN}
  const watcher = window.__sbActChurnWatcher;
  if (watcher) {
    window.__sbActChurnRecord(watcher.takeRecords());
    watcher.disconnect();
  }
  window.__sbActChurnWatcher = null;
  window.__sbActChurnSince = 0;
  window.__sbActUnsteady = window.__sbActChurn instanceof Set ? window.__sbActChurn : new Set();
  window.__sbActUnsteadyShapes = window.__sbActChurnShapes instanceof Set ? window.__sbActChurnShapes : new Set();
  const before = new Map();
  for (const el of sbTextHolders()) before.set(el, el.parentElement);
  window.__sbActShownBefore = before;
  window.__sbActBodyKids = new Set(document.body ? document.body.children : []);
  return true;
})()`;
