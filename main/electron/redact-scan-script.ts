/** The script injected into the page to find what must be blacked out in a screenshot. */

import { AFFINE_FN, type Rect, type SpareElement } from './redact-geometry.js';
import { CLEAN_FN_SOURCE, DIGITS_PATTERN, EMAIL_PATTERN, INVISIBLE_PATTERN, LONGTEXT_MIN_WORDS, type PrivatePattern } from './redact-patterns.js';

/** Elements whose box is always blacked out in the screenshot. */
export const BLACKED_OUT_SELECTOR = 'input, textarea, img';

/**
 * Injected into the page: finds PII text (EMAIL_PATTERN, DIGITS_PATTERN, LONGTEXT_MIN_WORDS, and a private page's `extra`
 * patterns from addons/assistant/act/private-page.ts), the box of every input/textarea/img, and every `[data-sb-ref]` element's live rect, all
 * restricted to what the crop rect will actually contain, and all in TOP-page coordinates. It looks through the
 * top document, every open shadow root and every same-origin frame (nested as deep as MAX_DEPTH), because the
 * digest gives pictures in those refs too and the pixels of an email inside one are no different from any other.
 * What it cannot read it reports in `unscannable` instead of skipping in silence: a frame from another site (or a
 * sandboxed one) or an object/embed overlapping the crop, and a custom element with no open shadow root and no
 * children (a closed shadow root looks exactly like that to a page script). The caller fails closed on any.
 * `spare` is the one picture a look was asked for: it is the single element with that ref AND that exact box, so a
 * page copying the ref onto another picture does not get that one shown.
 */
export function buildScanScript(crop: Rect, spare?: SpareElement, extra: readonly PrivatePattern[] = []): string {
  return `(() => {
    const EMAIL_RE = /${EMAIL_PATTERN}/g;
    const DIGITS_RE = /${DIGITS_PATTERN}/g;
    const EXTRA_RES = [${extra.map((p) => `new RegExp(${JSON.stringify(p.source)}, ${JSON.stringify(`${p.flags}g`)})`).join(', ')}];
    const LONGTEXT_MIN_WORDS = ${LONGTEXT_MIN_WORDS};
    const INVISIBLE_ALL = new RegExp(${JSON.stringify(INVISIBLE_PATTERN)}, 'gu');
    ${CLEAN_FN_SOURCE}
    const MAX_DEPTH = 16;
    const crop = ${JSON.stringify(crop)};
    const spare = ${JSON.stringify(spare ?? null)};
    const BLACKED_OUT = ${JSON.stringify(BLACKED_OUT_SELECTOR)};
    ${AFFINE_FN}

    function inCrop(r) {
      return r.x < crop.x + crop.width && r.x + r.width > crop.x && r.y < crop.y + crop.height && r.y + r.height > crop.y;
    }
    function sameBox(a, b) {
      return Math.abs(a.x - b.x) < 1.5 && Math.abs(a.y - b.y) < 1.5 && Math.abs(a.width - b.width) < 1.5 && Math.abs(a.height - b.height) < 1.5;
    }
    function rectsFromRange(node, start, end, a) {
      const range = node.ownerDocument.createRange();
      range.setStart(node, start);
      range.setEnd(node, end);
      return Array.from(range.getClientRects())
        .map((r) => sbMapRect(r, a))
        .filter((r) => r.width > 0 && r.height > 0 && inCrop(r));
    }

    const matches = [];
    const boxes = [];
    const liveRects = [];
    const unscannable = [];
    let spared = false;

    function scanText(base, a) {
      if (!base) return;
      const walker = base.ownerDocument.createTreeWalker(base, NodeFilter.SHOW_TEXT, {
        acceptNode(n) {
          const p = n.parentElement;
          if (!p) return n.parentNode && n.parentNode.nodeType === 11 ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
          if (['SCRIPT', 'STYLE', 'NOSCRIPT'].includes(p.tagName)) return NodeFilter.FILTER_REJECT;
          return NodeFilter.FILTER_ACCEPT;
        },
      });
      // Text nodes by their nearest block-level ancestor: PII split by markup across nodes (<b>joe</b>@example.com) is
      // caught by testing the joined text of each group (see below), as addons/assistant/main/electron/cdp-redact.ts does from the snapshot.
      const groups = new Map();
      const win = base.ownerDocument.defaultView;
      function blockOf(n) {
        for (let el = n.parentElement; el; el = el.parentElement) {
          const d = win.getComputedStyle(el).display;
          if (!(d === 'inline' || d.startsWith('inline-') || d === 'contents' || d.startsWith('ruby'))) return el;
        }
        return null;
      }
      // Each text is read through sbClean (invisible characters dropped, NBSP and line breaks as a space, NFKC, all by code
      // point) with an offset map back to the original; emails are also matched on the view with line breaks dropped, because
      // a newline inside an address is read by the eye as the address continuing.
      function scanKind(node, kind, re, view, a) {
        let m;
        re.lastIndex = 0;
        while ((m = re.exec(view.clean))) {
          if (m[0].length === 0) { re.lastIndex++; continue; }
          const rects = rectsFromRange(node, view.from[m.index], view.to[m.index + m[0].length - 1], a);
          if (rects.length) matches.push({ kind, rects });
        }
      }
      let node;
      while ((node = walker.nextNode())) {
        const text = node.textContent || '';
        if (!text.trim()) continue;
        const view = sbClean(text, false);
        const joined = sbClean(text, true);
        const block = blockOf(node);
        const group = groups.get(block) || { nodes: [], text: '', joined: '' };
        group.nodes.push(node);
        group.text += view.clean;
        group.joined += joined.clean;
        groups.set(block, group);
        scanKind(node, 'email', EMAIL_RE, view, a);
        scanKind(node, 'email', EMAIL_RE, joined, a);
        for (const re of [DIGITS_RE, ...EXTRA_RES]) scanKind(node, 'digits', re, view, a);
        const wordCount = text.replace(INVISIBLE_ALL, ' ').trim().split(/\\s+/).length;
        if (wordCount > LONGTEXT_MIN_WORDS) {
          const rects = rectsFromRange(node, 0, text.length, a);
          if (rects.length) matches.push({ kind: 'longtext', rects });
        }
      }
      for (const group of groups.values()) {
        if (group.nodes.length < 2) continue;
        EMAIL_RE.lastIndex = DIGITS_RE.lastIndex = 0;
        const hit = EMAIL_RE.test(group.text) || (EMAIL_RE.lastIndex = 0, EMAIL_RE.test(group.joined)) || DIGITS_RE.test(group.text) || EXTRA_RES.some((re) => ((re.lastIndex = 0), re.test(group.text))) || group.text.trim().split(/\\s+/).length > LONGTEXT_MIN_WORDS;
        if (!hit) continue;
        for (const n of group.nodes) {
          const rects = rectsFromRange(n, 0, (n.textContent || '').length, a);
          if (rects.length) matches.push({ kind: 'group', rects });
        }
      }
    }

    function scanRoot(root, win, depth) {
      if (depth > MAX_DEPTH) {
        unscannable.push('nested too deeply to read');
        return;
      }
      const a = sbAffineOf(win);
      const isDoc = root.nodeType === 9;
      scanText(isDoc ? root.body || root.documentElement : root, a);
      for (const el of Array.from(root.querySelectorAll('*'))) {
        const tag = el.tagName;
        // Typed values and pictures are blacked out whether or not the scanner recognises what is in them.
        // The one picture a look was asked for is the thing being shown, so only that exact element is spared.
        if (el.matches(BLACKED_OUT)) {
          const r = sbMapRect(el.getBoundingClientRect(), a);
          if (spare && !spared && (el.getAttribute('data-sb-ref') === spare.ref || el.getAttribute('data-sb-look') === spare.ref) && sameBox(r, spare.rect)) spared = true;
          else if (inCrop(r)) boxes.push(r);
        }
        if (el.hasAttribute('data-sb-ref')) {
          const r = sbMapRect(el.getBoundingClientRect(), a);
          if (inCrop(r)) liveRects.push({ ref: el.getAttribute('data-sb-ref'), rect: r });
        }
        if (el.shadowRoot) {
          scanRoot(el.shadowRoot, win, depth + 1);
        } else if (tag.includes('-') && el.children.length === 0) {
          const r = sbMapRect(el.getBoundingClientRect(), a);
          if (r.width > 0 && r.height > 0 && inCrop(r)) unscannable.push('a component whose inside cannot be read (' + tag.toLowerCase() + ')');
        }
        if (tag === 'IFRAME' || tag === 'FRAME' || tag === 'OBJECT' || tag === 'EMBED') {
          let inner = null;
          try {
            inner = el.contentDocument;
          } catch {
            inner = null;
          }
          if (inner && inner.defaultView) {
            scanRoot(inner, inner.defaultView, depth + 1);
          } else {
            const r = sbMapRect(el.getBoundingClientRect(), a);
            if (r.width > 0 && r.height > 0 && inCrop(r)) unscannable.push('an embedded ' + tag.toLowerCase() + ' that cannot be read');
          }
        }
      }
    }

    scanRoot(document, window, 0);
    return JSON.stringify({ matches, liveRects, boxes, unscannable });
  })();`;
}
