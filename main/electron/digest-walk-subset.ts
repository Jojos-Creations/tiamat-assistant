/**
 * Page-side helper the visible-text walk interpolates into its own scope: holds the walk's text to a subset of the
 * page's `innerText`, in its order.
 *
 * The walk judges what a person can see; the browser's own rendered-text algorithm judges what is drawn at all. A text
 * node the walk keeps is written out only as a slice of `document.body.innerText`, found after the slice before it, so
 * the walk can remove text from what `innerText` reads but can never add text, or reorder it.
 */
import { WALK_FOLD_FN } from './digest-walk-fold.js';

export const WALK_SUBSET_FN = String.raw`${WALK_FOLD_FN}
    // A short run (a lone "x", a "1") can be found far past where it belongs when the browser draws it differently or not
    // at all, and everything between would be lost. So long runs are placed first, and a short one only between its two neighbours.
    const ANCHOR = 12;
    const toRendered = (pieces, nodes, spans, shown, limits) => {
      const began = now();
      const rendered = (document.body && document.body.innerText) || '';
      const r = fold(rendered);
      const keys = pieces.map((p, i) => (nodes[i] ? fold(p).out : ''));
      const pos = new Array(pieces.length).fill(-1);
      let over = false;
      const late = (i) => over || ((i & 63) === 0 && now() - began > limits.ms && (over = true));
      let cursor = 0;
      for (let i = 0; i < pieces.length; i++) {
        if (keys[i].length < ANCHOR || late(i)) continue;
        pos[i] = r.out.indexOf(keys[i], cursor);
        if (pos[i] >= 0) cursor = pos[i] + keys[i].length;
      }
      const next = new Array(pieces.length);
      let bound = r.out.length;
      for (let i = pieces.length - 1; i >= 0; i--) {
        next[i] = bound;
        if (keys[i].length >= ANCHOR && pos[i] >= 0) bound = pos[i];
      }
      cursor = 0;
      for (let i = 0; i < pieces.length; i++) {
        const key = keys[i];
        if (key && key.length < ANCHOR && !late(i)) {
          const at = r.out.indexOf(key, cursor);
          pos[i] = at >= 0 && at + key.length <= next[i] ? at : -1;
        }
        if (pos[i] >= 0) cursor = pos[i] + key.length;
      }
      const kept = [];
      const moved = new Map();
      let old = 0;
      let length = 0;
      const put = (s) => {
        kept.push(s);
        length += s.length;
      };
      for (let i = 0; i < pieces.length; i++) {
        const piece = pieces[i];
        moved.set(old, length);
        old += piece.length;
        if (!nodes[i]) put(piece);
        else if (pos[i] < 0) shown.delete(nodes[i]);
        else {
          if (/^\s/.test(piece)) put(' ');
          put(rendered.slice(r.from[pos[i]], r.to[pos[i] + keys[i].length - 1]));
          if (/\s$/.test(piece)) put(' ');
        }
      }
      moved.set(old, length);
      for (const [el, [a, b]] of spans) spans.set(el, [moved.get(a), moved.get(b)]);
      return { text: kept.join(''), over };
    };`;
