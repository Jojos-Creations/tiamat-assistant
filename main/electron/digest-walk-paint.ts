/** Page-side helpers the visible-text walk interpolates into its own scope: how a computed style paints. */
export const walkPaintFns = (minOpacity: number): string => String.raw`    const colour = (value) => {
      const m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+)(%?))?\s*\)$/.exec(value || '');
      if (m) return { rgb: [+m[1], +m[2], +m[3]], alpha: m[4] === undefined ? 1 : m[5] ? +m[4] / 100 : +m[4] };
      const c = /^color\(\s*srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+)(%?))?\s*\)$/.exec(value || '');
      if (c) return { rgb: [+c[1] * 255, +c[2] * 255, +c[3] * 255], alpha: c[4] === undefined ? 1 : c[5] ? +c[4] / 100 : +c[4] };
      return null;
    };
    const scaleOf = (cs) => {
      let s = 1;
      const m = /^matrix(3d)?\(([^)]*)\)/.exec(cs.transform || '');
      if (m) {
        const v = m[2].split(',').map(parseFloat);
        const a = m[1] ? [v[0], v[1], v[4], v[5]] : [v[0], v[1], v[2], v[3]];
        const t = Math.min(Math.hypot(a[0], a[1]), Math.hypot(a[2], a[3]));
        if (!Number.isNaN(t)) s = t;
      }
      const own = cs.scale;
      if (own && own !== 'none') {
        const parts = own.split(/\s+/).slice(0, 2).map((p) => (p.endsWith('%') ? parseFloat(p) / 100 : parseFloat(p)));
        const p = Math.min(...parts.map(Math.abs));
        if (!Number.isNaN(p)) s *= p;
      }
      return s;
    };
    // The colour letters are drawn in, or null when it cannot be told. Letters with no fill of their own still show when outlined, or when an ancestor's background is clipped to them ('any' when that background is a picture).
    const fillOf = (cs, clipText) => {
      const fill = colour(cs.getPropertyValue('-webkit-text-fill-color')) || colour(cs.color);
      if (!fill || fill.alpha >= ${minOpacity}) return fill;
      const stroke = colour(cs.webkitTextStrokeColor);
      if (parseFloat(cs.webkitTextStrokeWidth) > 0 && stroke && stroke.alpha >= ${minOpacity}) return stroke;
      if (clipText) return clipText === 'any' ? null : clipText;
      return fill;
    };
    // A background clipped to the text paints the letters, not the box: what the letters are painted in, for the walk to carry down.
    const clipTextOf = (cs, image, own, clipText) => {
      if (!/text/.test(cs.backgroundClip || '') && !/text/.test(cs.webkitBackgroundClip || '')) return undefined;
      if (image) return 'any';
      return own && own.alpha >= ${minOpacity} ? { rgb: own.rgb, alpha: 1 } : clipText;
    };
    // Elements drawn in the top layer, above the page and outside every ancestor's clip and effects.
    const topLayer = new Set();
    for (const sel of [':popover-open', ':modal', ':fullscreen']) {
      try {
        for (const el of document.querySelectorAll(sel)) topLayer.add(el);
      } catch (e) { /* a selector this engine does not know matches nothing */ }
    }
    // Whether a clip-path leaves no area to draw in: a polygon whose points enclose nothing, or a zero-sized circle or ellipse.
    const emptyShape = (value, w, h) => {
      if (/^(circle|ellipse)\(\s*0(px|%)?(\s+0(px|%)?)?\s*(at[^)]*)?\)/.test(value)) return true;
      const poly = /^polygon\((.*)\)$/.exec(value);
      if (!poly || !(w > 0 && h > 0)) return false;
      const points = poly[1].split(',').map((p) => p.trim()).filter((p) => !/^(evenodd|nonzero)$/.test(p)).map((p) => {
        const [x, y] = p.split(/\s+/).map((v, i) => (/%$/.test(v) ? (parseFloat(v) / 100) * (i ? h : w) : /^-?[\d.]+(px)?$/.test(v) ? parseFloat(v) : NaN));
        return [x, y];
      });
      if (points.length < 1 || points.some(([x, y]) => Number.isNaN(x) || Number.isNaN(y))) return false;
      let area = 0;
      points.forEach(([x, y], i) => {
        const [nx, ny] = points[(i + 1) % points.length];
        area += x * ny - nx * y;
      });
      return Math.abs(area) / 2 < 0.5;
    };`;
