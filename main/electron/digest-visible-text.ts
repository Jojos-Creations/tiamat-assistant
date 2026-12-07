/**
 * Page-side helper: the text a person can see, in place of `innerText`.
 *
 * `innerText` drops `display:none` and `visibility:hidden` but keeps text that is transparent, a pixel high, off
 * screen, or the colour of its background, which is where a page hides instructions for the model. This walk drops a
 * subtree when its box cannot show anything, and a run of text when its own paint cannot be seen. It only removes:
 * what it keeps is written out as slices of the page's `innerText`, in order (digest-walk-subset.ts).
 *
 * It never fails open: past its budget it keeps what it covered, stops, and says so (`cut`). It never hands the page
 * back to unfiltered `innerText`, so a page large enough to exhaust the budget cannot switch the filter off. The same
 * text serves the excerpt, its item numbering (`spans`) and `read` (`shown`: the text nodes drawn).
 */
import { WALK_CLIP_FNS } from './digest-walk-clip.js';
import { walkPaintFns } from './digest-walk-paint.js';
import { WALK_SUBSET_FN } from './digest-walk-subset.js';

/** Elements the walk looks at before it stops. A page with more is cut short, never read unfiltered. */
export const WALK_MAX_NODES = 60_000;
/** Milliseconds the walk may take before it stops. */
export const WALK_MAX_MS = 2_000;

/** Text this faint (product of opacities, and the text colour's own alpha) is taken as not there. */
const MIN_OPACITY = 0.1;
/** Type below this many pixels, and a box scaled below this fraction, cannot be read. */
const MIN_FONT_PX = 4;
const MIN_SCALE = 0.1;
/** A box narrower or shorter than this that clips what it holds shows nothing. */
const MIN_BOX_PX = 2;
/** Euclidean distance in RGB, out of 441, under which text is the colour of what it sits on. */
const SAME_COLOUR = 12;

export const VISIBLE_TEXT_FN = String.raw`function sbWalkVisible(root, limits) {
    const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
    const started = now();
    const SKIP = /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|HEAD|IFRAME|FRAME)$/;
    const INLINE = /^(inline|inline-block|inline-flex|inline-grid|inline-table|contents|ruby|ruby-text|ruby-base)$/;
    const pieces = [];
    const nodes = [];
    let length = 0;
    let last = '';
    const spans = new Map();
    const shown = new WeakSet();
    const seen = new WeakSet();
    let count = 0;
    let cut = false;
    const placedTop = new WeakSet();
    const emit = (s, node) => {
      if (!s) return;
      pieces.push(s);
      nodes.push(node || null);
      length += s.length;
      last = s[s.length - 1];
    };
    const newline = () => {
      if (length && last !== '\n') emit('\n');
    };
    const range = document.createRange();
    const rectOfText = (node) => {
      range.selectNodeContents(node);
      return range.getBoundingClientRect();
    };
    ${WALK_CLIP_FNS}
    ${walkPaintFns(MIN_OPACITY)}
${WALK_SUBSET_FN}
    // Whether something other than the text's own element and its ancestors paints behind it (a layer, a picture), which a colour test on the ancestors cannot see.
    const paintedBehind = (el, node) => {
      const r = rectOfText(node);
      if (!(r.width > 0 && r.height > 0)) return false;
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      if (x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight) return false;
      for (const hit of document.elementsFromPoint(x, y)) {
        if (hit === document.documentElement || hit === document.body || hit === el || hit.contains(el)) continue;
        if (/^(IMG|VIDEO|CANVAS|SVG|PICTURE)$/i.test(hit.tagName)) return true;
        const cs = getComputedStyle(hit);
        const bg = colour(cs.backgroundColor);
        if ((bg && bg.alpha > 0) || (cs.backgroundImage && cs.backgroundImage !== 'none')) return true;
      }
      return false;
    };
    const canvas = (() => {
      const scheme = getComputedStyle(document.documentElement).colorScheme || '';
      return /dark/.test(scheme) ? null : [255, 255, 255];
    })();

    const topCtx = { opacity: 1, scale: 1, bg: canvas, clips: [viewArea], abs: [viewArea], fixedClips: [viewArea] };

    // A top-layer element inside a subtree the walk left as hidden is still drawn: read where it sits, or at the end from a shadow root.
    const visit = (el, ctx) => {
      visitOwn(el, ctx);
      if (topLayer.size) for (const t of topLayer) if (!cut && !placedTop.has(t) && el !== t && el.contains(t)) visit(t, topCtx);
    };
    function visitOwn(el, ctx) {
      if (cut || SKIP.test(el.tagName)) return;
      if (++count > limits.nodes || ((count & 127) === 0 && now() - started > limits.ms)) {
        cut = true;
        return;
      }
      // Drawn above the page: its ancestors' clips, opacity and size do not reach it.
      if (topLayer.has(el)) {
        ctx = topCtx;
        placedTop.add(el);
      }
      const cs = getComputedStyle(el);
      const display = cs.display;
      if (display === 'none') return;
      // A display:contents element makes no box, so checkVisibility is false for it, and its own opacity, transform, clip and background paint nothing.
      const flow = display !== 'contents';
      if (flow && typeof el.checkVisibility === 'function' && !el.checkVisibility()) return;
      let opacity = ctx.opacity * (!flow || Number.isNaN(parseFloat(cs.opacity)) ? 1 : parseFloat(cs.opacity));
      const filter = flow && /opacity\(\s*([\d.]+)(%?)\s*\)/.exec(cs.filter || '');
      if (filter) opacity *= filter[2] ? +filter[1] / 100 : +filter[1];
      if (opacity < ${MIN_OPACITY}) return;
      const scale = ctx.scale * (flow ? scaleOf(cs) : 1);
      if (scale < ${MIN_SCALE}) return;
      const clip = flow && /^(absolute|fixed)$/.test(cs.position) && /^rect\(([^)]*)\)/.exec(cs.clip || '');
      if (clip) {
        const v = clip[1].split(/[ ,]+/).filter(Boolean).map(parseFloat);
        if (v.length === 4 && (v[1] - v[3] <= 0 || v[2] - v[0] <= 0)) return;
      }
      let rect = null;
      const box = () => rect || (rect = el.getBoundingClientRect());
      const incoming = clipsAbove(cs, flow, ctx);
      if (flow) {
        const clipX = cs.overflowX && cs.overflowX !== 'visible';
        const clipY = cs.overflowY && cs.overflowY !== 'visible';
        if ((clipX || clipY) && !/^inline$/.test(display)) {
          const r = box();
          if ((clipX && r.width < ${MIN_BOX_PX}) || (clipY && r.height < ${MIN_BOX_PX})) return;
        }
        const path = /^inset\(([^)]*)\)/.exec(cs.clipPath || '');
        if (cs.clipPath && cs.clipPath !== 'none' && emptyShape(cs.clipPath, box().width, box().height)) return;
        if (path) {
          const r = box();
          if (r.width > 0 && r.height > 0) {
            const side = path[1].split(/\s+round\s+/)[0].trim().split(/\s+/);
            const [a, b = a, c = a, d = b] = side;
            const len = (v, size) => (v.endsWith('%') ? (size * parseFloat(v)) / 100 : parseFloat(v));
            if (len(d, r.width) + len(b, r.width) >= r.width || len(a, r.height) + len(c, r.height) >= r.height) return;
          }
        }
        // A box wholly outside what can be scrolled into view; an overflow clip is left to the text test, since text overflows its box.
        const r = box();
        if (r.width > 0 && r.height > 0 && incoming.some((c) => c.edge && !meets(r, c))) return;
      }
      const image = flow && cs.backgroundImage && cs.backgroundImage !== 'none';
      const own = flow ? colour(cs.backgroundColor) : null;
      const clipText = flow ? clipTextOf(cs, image, own, ctx.clipText) : undefined;
      // A background clipped to the text paints the letters, not what they sit on.
      const paints = clipText === undefined;
      let bg = ctx.bg;
      if (paints && image) bg = null;
      else if (paints && own && own.alpha >= 0.99) bg = own.rgb;
      else if (paints && own && own.alpha > 0 && bg) bg = bg.map((v, i) => v * (1 - own.alpha) + own.rgb[i] * own.alpha);
      const next = { opacity, scale, bg, clipText: clipText === undefined ? ctx.clipText : clipText, ...clipsBelow(el, cs, display, flow, ctx, box, incoming) };

      // What this element's own text may be: not hidden, not tiny, not faint, not the colour of what it sits on.
      let paint;
      const paintOf = () => {
        if (paint) return paint;
        paint = { ok: true, pre: /^(pre|break-spaces)/.test(cs.whiteSpace || '') || cs.whiteSpace === 'pre-line', upper: cs.textTransform === 'uppercase', lower: cs.textTransform === 'lowercase', rgb: null };
        if (cs.visibility === 'hidden' || cs.visibility === 'collapse') paint.ok = false;
        else if (parseFloat(cs.fontSize) < ${MIN_FONT_PX}) paint.ok = false;
        else {
          const fill = fillOf(cs, next.clipText);
          if (fill && fill.alpha < ${MIN_OPACITY}) paint.ok = false;
          else if (fill && bg) {
            paint.under = bg;
            paint.rgb = fill.rgb.map((v, i) => v * fill.alpha + bg[i] * (1 - fill.alpha));
          }
        }
        return paint;
      };

      const block = !INLINE.test(display);
      if (el.tagName === 'BR') {
        emit('\n');
        return;
      }
      if (block) newline();
      if (display === 'table-cell' && length && last !== '\n') emit(' ');
      const start = length;
      let kids = el.childNodes;
      // Fallback content and skipped contents are not drawn; innerText leaves them out, and so does the walk.
      if (/^(CANVAS|VIDEO|AUDIO|METER|PROGRESS)$/.test(el.tagName) || (flow && cs.contentVisibility === 'hidden')) kids = [];
      else if (el.shadowRoot) kids = el.shadowRoot.childNodes;
      else if (el.tagName === 'SLOT' && typeof el.assignedNodes === 'function' && el.assignedNodes({ flatten: true }).length) kids = el.assignedNodes({ flatten: true });
      for (const kid of kids) {
        if (cut) break;
        // A closed details draws only its summary: text beside the summary is as hidden as its elements.
        if (el.tagName === 'DETAILS' && !el.open && !(kid.nodeType === 1 && kid.tagName === 'SUMMARY')) continue;
        if (kid.nodeType === 1) visit(kid, next);
        else if (kid.nodeType === 3) {
          seen.add(kid);
          const value = kid.nodeValue;
          if (!value || !value.trim()) {
            if (value && last !== '\n' && last !== ' ') emit(' ');
            continue;
          }
          const p = paintOf();
          if (!p.ok) continue;
          if (undrawn(kid, next.clips)) continue;
          if (p.rgb && p.under && Math.hypot(p.rgb[0] - p.under[0], p.rgb[1] - p.under[1], p.rgb[2] - p.under[2]) < ${SAME_COLOUR} && !paintedBehind(el, kid)) continue;
          let t = p.pre ? value : value.replace(/[\t\n\r\f ]+/g, ' ');
          if (p.upper) t = t.toUpperCase();
          else if (p.lower) t = t.toLowerCase();
          shown.add(kid);
          emit(t, kid);
        }
      }
      if (block) newline();
      spans.set(el, [start, length]);
    }

    visit(root, { opacity: 1, scale: 1, bg: canvas, clips: [pageArea], abs: [pageArea], fixedClips: [viewArea] });
    for (const el of topLayer) if (!placedTop.has(el) && !cut) visit(el, topCtx);
    const held = toRendered(pieces, nodes, spans, shown, limits);
    return { text: held.text, cut: cut || held.over, spans, shown, seen };
  }`;
