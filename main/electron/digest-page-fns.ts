/** Page-side helpers the digest script interpolates, kept apart because addons/assistant/main/electron/digest-script.ts is already long. */

/** Page-side helper: the elements that hold some of the page's text and are drawn now, in document order. */
export const TEXT_HOLDERS_FN = `function sbTextHolders() {
    const out = new Set();
    if (!document.body) return out;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const el = n.parentElement;
      if (!el || out.has(el) || !n.nodeValue.trim() || el.closest('script, style, noscript, template')) continue;
      if (el.checkVisibility({ visibilityProperty: true })) out.add(el);
    }
    return out;
  }`;

/**
 * Page-side helper: an element's name from its aria-label. A link or button whose label leaves out the words on it
 * (every language in a menu labelled "homepage") is named by those words, with the label after them.
 */
export const OWN_WORDS_FN = `function sbOwnWords(el, aria) {
    const shown = /^(A|BUTTON)$/.test(el.tagName) ? (el.textContent || '').trim().replace(/\\s+/g, ' ') : '';
    const words = /\\p{L}{2}/u.test(shown) && shown.length <= 60 && !aria.toLowerCase().includes(shown.toLowerCase());
    return words ? (shown + ' (' + aria + ')').slice(0, 120) : aria;
  }`;
