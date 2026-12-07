/**
 * Page-side naming of a control, shared by the digest (what a click is judged by) and the read of what a submit would
 * press (addons/assistant/main/electron/actuate-press.ts), so the two can never name one control differently. Defines accessibleName(el) and
 * the helpers it needs, in HTML-AAM's order: aria-labelledby first.
 */
import { OWN_WORDS_FN } from './digest-page-fns.js';
import { LABEL_FNS } from './control-label.js';

export const CONTROL_NAME_FNS = `${OWN_WORDS_FN}${LABEL_FNS}
  function accessibleName(el) {
    // The button's own shown words stay beside the label, as with aria-label, so a mislabelled pay button is still seen.
    const labelled = sbLabelledBy(el); if (labelled) return sbOwnWords(el, labelled);
    const type = el.tagName === 'INPUT' ? String(el.type).toLowerCase() : '';
    if (/^(image|submit|reset|button)$/.test(type)) {
      const named = [el.getAttribute('aria-label'), type === 'image' ? el.getAttribute('alt') : el.value, el.getAttribute('title')].find((t) => t && t.trim());
      return named ? named.trim().replace(/\\s+/g, ' ').slice(0, 120) : '';
    }
    const aria = el.getAttribute('aria-label');
    if (aria && aria.trim()) return sbOwnWords(el, aria.trim());
    if (el.labels && el.labels.length) {
      const text = Array.from(el.labels).map((l) => l.textContent || '').join(' ').trim();
      if (text) return text;
    }
    if ('placeholder' in el && el.placeholder) return String(el.placeholder).trim();
    // A select's text is every option run together ("SmallMedium"); its chosen one goes in value.
    if (el.tagName === 'SELECT') return pictureLabel(el);
    // A value names the control, so a picture beside it does not rename it; hidden words come after any shown picture.
    const hasValue = 'value' in el && el.value;
    const text = sbVisibleText(el) || (hasValue ? '' : shownPictureAlt(el)) || sbVisibleText(el, true);
    if (text) return withTitle(el, text.slice(0, 120));
    if ('value' in el && el.value) return String(el.value).slice(0, 120);
    return pictureLabel(el);
  }
  // A hover label that says more than the text: "2 hours ago" titled with the date, "1.2k" with the
  // exact count. Left off when one contains the other, as with a link titled by its article name.
  function withTitle(el, text) {
    const title = (el.getAttribute('title') || '').trim().replace(/\\s+/g, ' ');
    const t = title.toLowerCase(), x = text.toLowerCase(), cut = x.replace(/\\s*(\\.{3}|\u2026)$/, '');
    if (!title || t.includes(x) || x.includes(t)) return text;
    if (cut !== x && cut && t.startsWith(cut)) return title.slice(0, 200); // words cut short ("Our Band Could Be ..."): the title is the whole name
    return (text + ' (' + title.slice(0, 120) + ')').slice(0, 240);
  }
  // What a text-free element shows, in words: its own label, a picture's alt text, or failing those the
  // words of its class names. A rating drawn with icon fonts ("star-rating Five") or a link wrapped
  // around a cover image has no text at all, so without this the model cannot see it.
  function pictureLabel(el) {
    const own = el.getAttribute('aria-label') || el.getAttribute('title');
    if (own && own.trim()) return own.trim().slice(0, 120);
    const alt = pictureAltText(el);
    if (alt) return alt;
    const img = el.tagName === 'IMG' ? el : el.querySelector('img');
    const file = fileWords(img);
    if (file) return file;
    // A link that is only a picture, in a card with a heading: the card's words are the link's name.
    const card = img ? cardLabel(el) : '';
    if (card) return card.slice(0, 120);
    const words = typeof el.className === 'string'
      ? el.className.split(/[\\s_-]+|(?<=[a-z])(?=[A-Z])/).filter((w) => w.length > 1)
      : [];
    return Array.from(new Set(words)).join(' ').slice(0, 60);
  }
  function pictureAltText(el) { const pic = el.querySelector('img[alt], [role="img"][aria-label], svg title'); const alt = pic && (pic.getAttribute('alt') || pic.getAttribute('aria-label') || pic.textContent); return alt && alt.trim() ? alt.trim().slice(0, 120) : ''; }
  // The first picture under el that is shown, from el down to it. An svg's title is never drawn itself, so its svg is checked.
  function shownPictureAlt(el) {
    for (const pic of el.querySelectorAll('img[alt], [role="img"][aria-label], svg title')) {
      let shown = true;
      for (let n = pic.tagName.toLowerCase() === 'title' ? pic.parentElement : pic; shown && n; n = n === el ? null : n.parentElement) shown = sbShown(n);
      const alt = pic.getAttribute('alt') || pic.getAttribute('aria-label') || pic.textContent;
      if (shown && alt && alt.trim()) return alt.trim().slice(0, 120);
    }
    return '';
  }
  // An image with no alt text is still often named by its file: "Eiffel_Tower_at_night.jpg". Hashes and
  // size codes are not words, so a name needs at least two real ones. Lazy-loaded images keep the real file in
  // data-src or a srcset, and a <picture> in its <source>s, while src is a placeholder.
  function wordsOfUrl(src) {
    if (!src || src.startsWith('data:')) return '';
    let base = '';
    try {
      base = decodeURIComponent(src.split(/[?#]/)[0].split('/').pop() || '');
    } catch {
      base = src.split(/[?#]/)[0].split('/').pop() || '';
    }
    base = base.replace(/\\.[a-z0-9]+$/i, '');
    const words = base.split(/[^A-Za-z]+/).filter((w) => w.length > 2 && !/^[a-f]+$/i.test(w) && !/^(img|image|jpg|png|webp|thumb|large|small|medium|px)$/i.test(w));
    return words.length >= 2 ? words.join(' ').slice(0, 80) : '';
  }
  const firstUrl = (srcset) => (srcset || '').trim().split(/\\s+/)[0] || '';
  function fileWords(img) {
    if (!img) return '';
    const urls = [img.currentSrc, img.getAttribute('src')];
    for (const attr of ['data-src', 'data-original', 'data-lazy-src', 'data-lazy', 'data-image', 'data-hi-res-src']) urls.push(img.getAttribute(attr));
    for (const attr of ['srcset', 'data-srcset']) urls.push(firstUrl(img.getAttribute(attr)));
    if (img.parentElement && img.parentElement.tagName === 'PICTURE') {
      for (const source of img.parentElement.querySelectorAll('source')) urls.push(firstUrl(source.getAttribute('srcset') || source.getAttribute('data-srcset')));
    }
    for (const url of urls) {
      const words = wordsOfUrl(url);
      if (words) return words;
    }
    return '';
  }
  // The words of a text node tree, leaving out scripts and styles (textContent would include them). An SVG's own
  // <style> has a lower-case tag name.
  function plainText(node) {
    const out = [];
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.parentElement && /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/i.test(n.parentElement.tagName) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    for (let n = walker.nextNode(); n && out.length < 200; n = walker.nextNode()) out.push(n.nodeValue);
    return out.join(' ').replace(/\\s+/g, ' ').trim();
  }
  // The text of the card the picture sits in: the heading of the smallest block around it that holds no other
  // picture, else that block's own words when they are short. A block with several pictures, or a long text, is a
  // section of the page rather than this picture's card, so it says nothing about it.
  function cardLabel(el) {
    let box = el;
    for (let i = 0; i < 4 && box.parentElement; i += 1) {
      box = box.parentElement;
      if (/^(BODY|HTML|MAIN)$/.test(box.tagName)) return '';
      if (box.querySelectorAll('img, canvas, video').length > 1) return '';
      const heading = box.querySelector('h1, h2, h3, h4, h5, h6, [role="heading"]');
      const h = heading && plainText(heading);
      if (h) return h.slice(0, 120);
      const text = plainText(box);
      if (text) return text.length <= 140 ? text : '';
    }
    return '';
  }`;
