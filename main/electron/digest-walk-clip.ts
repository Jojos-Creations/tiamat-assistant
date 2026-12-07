/** Page-side helpers the visible-text walk interpolates into its own scope, where `range` comes from. */
export const WALK_CLIP_FNS = String.raw`    const meets = (r, c) => r.right > c.left && r.left < c.right && r.bottom > c.top && r.top < c.bottom;
    // The areas a person can bring into view: the document from its start (from its right edge when it runs right to left), and the viewport for a fixed box.
    const rtl = getComputedStyle(document.documentElement).direction === 'rtl';
    const pageArea = { edge: true, left: rtl ? -Infinity : -window.scrollX, right: rtl ? document.documentElement.clientWidth - window.scrollX : Infinity, top: -window.scrollY, bottom: Infinity };
    const viewArea = { edge: true, left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
    // Whether none of a text node's own lines is drawn: each is outside an area it is clipped to or can be scrolled into. The element's box cannot say, since text overflows a box of no size.
    const undrawn = (node, clips) => {
      if (typeof range.getClientRects !== 'function') return false; // jsdom has no layout
      range.selectNodeContents(node);
      const rects = range.getClientRects();
      if (!rects.length) return false;
      for (const r of rects) if (r.width > 0 && r.height > 0 && clips.every((c) => meets(r, c))) return false;
      return true;
    };
    // The areas an element is drawn inside. Clipping follows the containing-block chain: an absolutely placed box is clipped only by what lies between it and its own containing block, a fixed one by the viewport or the transformed box that holds it.
    const clipsAbove = (cs, flow, ctx) => (!flow ? ctx.clips : cs.position === 'fixed' ? ctx.fixedClips : cs.position === 'absolute' ? ctx.abs : ctx.clips);
    const clipsBelow = (el, cs, display, flow, ctx, box, incoming) => {
      let clips = incoming;
      // The page's own scroller is pageArea already: html, and body when it hands its overflow to the viewport. Their clip is the viewport's, which clips nothing a scroll cannot reach.
      const page = el === document.documentElement || (el === document.body && getComputedStyle(document.documentElement).overflowX === 'visible');
      if (flow && display !== 'inline' && !page) {
        const scrolls = /auto|scroll/.test(cs.overflowX + cs.overflowY);
        const paint = /paint|strict|content/.test(cs.contain || '');
        const cx = el !== document.body && (paint || cs.overflowX === 'hidden' || cs.overflowX === 'clip');
        const cy = el !== document.body && (paint || cs.overflowY === 'hidden' || cs.overflowY === 'clip');
        const r = scrolls || cx || cy ? box() : null;
        // What a box that scrolls holds can be scrolled into its part that shows, so it is bounded by what can be scrolled to instead.
        if (scrolls && incoming.every((c) => meets(r, c))) {
          const left = cs.direction === 'rtl' ? r.left + el.clientLeft + el.clientWidth - el.scrollLeft - el.scrollWidth : r.left + el.clientLeft - el.scrollLeft;
          const top = r.top + el.clientTop - el.scrollTop;
          clips = [{ edge: true, left, top, right: left + el.scrollWidth, bottom: top + el.scrollHeight }];
        }
        if (cx || cy) clips = clips.concat([{ left: cx ? r.left : -Infinity, right: cx ? r.right : Infinity, top: cy ? r.top : -Infinity, bottom: cy ? r.bottom : Infinity }]);
      }
      const holdsFixed = flow && ((cs.transform && cs.transform !== 'none') || (cs.perspective && cs.perspective !== 'none') || (cs.filter && cs.filter !== 'none') || /transform|perspective|filter/.test(cs.willChange || '') || /paint|layout|strict|content/.test(cs.contain || ''));
      const positioned = holdsFixed || (flow && cs.position !== 'static');
      return { clips, abs: positioned ? clips : ctx.abs, fixedClips: holdsFixed ? clips : ctx.fixedClips };
    };`;
