/**
 * Page-side helper for the click that lands on something laid over its target (a cookie banner, a newsletter modal,
 * a sticky header). The rejection has to tell the model what is in the way and how to get rid of it, so this finds
 * the overlay as a person sees it -- the whole panel, not the bare image or span the pointer happened to hit -- gives
 * it a name from its own words, and finds the control that closes it. It only reads; the model decides whether to
 * click that control (nothing here dismisses anything).
 *
 * Injected into scripts that already have FIND_BY_REF_FN's neighbours in scope; defines `sbCoverInfo(hit)`, which
 * returns `{ covered, closeRef?, closeName? }`. A control it points at is given a `data-sb-ref` the same way the
 * digest does (from the window's own counter), so the model can use the ref on its next turn.
 */
import { COVER_RANK_FN } from './cover-rank.js';

export const COVER_INFO_FN = `
    // The parent in what is drawn: a slotted node's parent is the slot it is shown in, a shadow root's is its host.
    function sbParent(n) {
      if (n.assignedSlot) return n.assignedSlot;
      return n.parentNode && n.parentNode.nodeType === 11 ? n.parentNode.host : n.parentNode;
    }
    function sbContains(outer, inner) {
      for (let n = inner; n; n = sbParent(n)) if (n === outer) return true;
      return false;
    }
    function sbIsOverlay(n) {
      const role = n.getAttribute('role');
      if (n.tagName === 'DIALOG' || role === 'dialog' || role === 'alertdialog' || role === 'banner' || n.getAttribute('aria-modal') === 'true') return true;
      const cs = getComputedStyle(n);
      const z = parseInt(cs.zIndex, 10);
      return cs.position === 'fixed' || cs.position === 'sticky' || (cs.position !== 'static' && z >= 1);
    }
    // The outermost fixed/sticky/layered/dialog ancestor (the panel, not the picture in it), or null. An overlay that
    // holds \`target\` as well (an app shell the banner sits inside) is not the panel in the way, so the climb stops below it.
    function sbOverlayRoot(from, target) {
      let container = null;
      for (let n = from, i = 0; n && n.nodeType === 1 && i < 40 && !/^(BODY|HTML)$/.test(n.tagName); n = sbParent(n), i += 1) {
        if (sbIsOverlay(n)) {
          if (target && n !== from && sbContains(n, target)) break;
          container = n;
        }
      }
      return container;
    }
    // Whether something laid at a point is the target for a click's purposes: the target, a part of it or what it is a
    // part of (its label, the control its label stands for, the button wrapping it), or a skin of it (a layer with no words or controls of its own, inside its box or spread over it in its small wrapper).
    function sbIsTarget(hit, el) {
      for (let n = hit; n; n = sbParent(n)) if (n === el) return true;
      for (let n = el; n; n = sbParent(n)) if (n === hit && !/^(BODY|HTML)$/.test(n.tagName)) return true;
      const labels = el.labels ? Array.from(el.labels) : [];
      for (let n = hit; n; n = sbParent(n)) {
        if (n.tagName === 'LABEL' && (labels.includes(n) || n.control === el)) return true;
      }
      // A skin: a layer with no words (a one- or two-character glyph like \u00d7 does not count) and no controls of its own that
      // lies inside the target's box, or spreads over all of it within the small box that wraps the target (a clickable film
      // over a close button, a ripple layer). Anything else drawn above the target is a different thing laid over it, however small the
      // wrapper they share: a badge with text, an overlay with a close button of its own, a banner in the same fixed shell. That covers,
      // and the click moves to a point the target is drawn at when there is one.
      const words = (hit.textContent || '').trim().length > 2 || (hit.getAttribute && (hit.getAttribute('aria-label') || hit.getAttribute('title')));
      const sel = 'button, a[href], input, select, textarea, summary, [role="button"], [role="link"], [tabindex]';
      if (words || hit.matches(sel) || hit.querySelector(sel)) return false;
      const box = el.getBoundingClientRect();
      const r = hit.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return false;
      const within = (o, i) => i.left >= o.left - 1 && i.top >= o.top - 1 && i.right <= o.right + 1 && i.bottom <= o.bottom + 1;
      if (within(box, r)) return true;
      if (!within(r, box)) return false;
      const area = (b) => b.width * b.height;
      for (let w = sbParent(el), i = 0; w && w.nodeType === 1 && i < 2 && !/^(BODY|HTML)$/.test(w.tagName); w = sbParent(w), i += 1) {
        if (area(w.getBoundingClientRect()) <= 4 * Math.max(area(box), 1) + 400 && sbContains(w, hit)) return true;
      }
      return false;
    }
${COVER_RANK_FN}
    function sbCoverInfo(hit, target) {
      const squash = (t) => (t || '').trim().replace(/\\s+/g, ' ');
      const textOf = (n) => squash(n && (n.innerText || n.textContent));
      const parentOf = sbParent;
      const idsText = (n, attr) => {
        const root = n.getRootNode();
        return squash((n.getAttribute(attr) || '').split(/\\s+/).map((id) => (id && root.getElementById ? textOf(root.getElementById(id)) : '')).join(' '));
      };
      const container = sbOverlayRoot(hit, target);
      const panel = container || hit;
      const labelOf = (n) => {
        const own = squash(n.getAttribute('aria-label')) || idsText(n, 'aria-labelledby') || squash(n.getAttribute('title'));
        if (own) return own;
        const heading = n.querySelector && n.querySelector('h1, h2, h3, h4, h5, h6, [role="heading"]');
        const h = heading && textOf(heading);
        return h || '';
      };
      let name = labelOf(panel) || textOf(panel);
      // A bare image or an empty layer: the words of the nearest block around it that has some.
      for (let n = parentOf(panel), i = 0; !name && n && n.nodeType === 1 && i < 6 && !/^(BODY|HTML)$/.test(n.tagName); n = parentOf(n), i += 1) {
        name = labelOf(n) || textOf(n);
        if (name.length > 160) name = '';
      }
      if (!name) {
        const alt = hit.getAttribute && (hit.getAttribute('alt') || hit.getAttribute('aria-label'));
        name = alt ? 'an image: ' + squash(alt) : 'an unlabelled ' + (container ? 'overlay' : hit.tagName.toLowerCase() + ' layer');
      }
      name = name.slice(0, 80);

      // Close controls inside the panel: buttons and links (open shadow roots too), named by their label or class.
      const found = [];
      const visit = (root) => {
        for (const el of root.querySelectorAll('button, a[href], [role="button"], [role="link"], input[type="button"], input[type="submit"], summary, [aria-label]')) {
          found.push(el);
        }
        for (const el of root.querySelectorAll('*')) if (el.shadowRoot) visit(el.shadowRoot);
      };
      visit(panel);
      const cls = (el) => (typeof el.className === 'string' ? el.className : '') + ' ' + (el.id || '');
      const consent = /cookie|consent|privacy|gdpr|tracking|partners|preferences/i.test(textOf(panel).slice(0, 600) + ' ' + cls(panel));
      let best = null;
      for (const el of found) {
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        const label = squash(el.getAttribute('aria-label')) || squash(el.getAttribute('title')) || textOf(el) || squash(el.value);
        const rank = sbCloseRank([label, textOf(el), squash(el.value), squash(el.getAttribute('title'))], consent);
        if (rank && (!best || rank > best.rank)) best = { el, rank, label: label || 'close' };
      }
      const out = { covered: name };
      if (best) {
        if (!best.el.hasAttribute('data-sb-ref')) {
          window.__sbActRefSeq = (window.__sbActRefSeq || 0) + 1;
          best.el.setAttribute('data-sb-ref', 'e' + window.__sbActRefSeq);
        }
        out.closeRef = best.el.getAttribute('data-sb-ref');
        out.closeName = best.label.slice(0, 40);
      }
      return out;
    }
`;

/** What the covered-click rejection says, from `sbCoverInfo`'s result and whether the same ref was already refused as covered. */
export function coveredMessage(ref: string, cover: { covered: string; closeRef?: string; closeName?: string }, again: boolean): string {
  const by = JSON.stringify(cover.covered);
  const close = cover.closeRef ? `ref ${cover.closeRef}${cover.closeName ? ` (${JSON.stringify(cover.closeName)})` : ''}` : '';
  if (again) {
    return close
      ? `click: ref ${ref} is still covered by ${by} -- click ${close} to close it first; clicking ${ref} again will not work`
      : `click: ref ${ref} is still covered by ${by} -- clicking it again will not work; scroll, or find another way to dismiss that first`;
  }
  return close
    ? `click: ref ${ref} is covered by ${by}; its close control is ${close} -- click that first`
    : `click: ref ${ref} is covered by ${by} -- close or scroll past that first`;
}
