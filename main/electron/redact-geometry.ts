/** Crop-rect math, ref-label selection and the page-side coordinate transform of the redacted screenshot. Pure: no Electron. */

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RefLabel {
  label: number;
  ref: string;
  rect: Rect;
}

/** The part of a RefLabel that matters to a caller once the image is composited: which number means which ref. */
export interface LabelRef {
  label: number;
  ref: string;
}

// ---------------------------------------------------------------------------
// Pure logic: crop-rect math (no DOM, no Electron)
// ---------------------------------------------------------------------------

/**
 * Right 30% of the viewport width, top 15% of its height. Sign-in/login
 * controls sit here on every one of the three real pages probed while
 * building this feature (a fixture forum, Wikipedia, Hacker News) — see
 * addons/assistant/test/screenshot-redact.test.ts's containment check against those exact
 * recorded rects. A generous margin (real probes land at 80-88% width,
 * 1-3% height) is intentional: this heuristic only has to be right often
 * enough to be worth trying once, since it fires only as a last-chance
 * fallback right before a run would otherwise resolve 'stuck' anyway.
 */
export const DEFAULT_CROP_FRACTION = { x: 0.7, y: 0, width: 0.3, height: 0.15 } as const;

/** The one picture a look was asked for: its ref, and its box in top-page coordinates when it was located. */
export interface SpareElement {
  ref: string;
  rect: Rect;
}

/** Viewport (CSS px) -> the crop rect (CSS px) to pass directly to webContents.capturePage(). */
export function computeCropRect(viewport: { width: number; height: number }, fraction: Rect = DEFAULT_CROP_FRACTION): Rect {
  return {
    x: Math.round(viewport.width * fraction.x),
    y: Math.round(viewport.height * fraction.y),
    width: Math.round(viewport.width * fraction.width),
    height: Math.round(viewport.height * fraction.height),
  };
}

function rectsIntersect(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

/** Translate a page-space rect into the cropped image's own local coordinate space, clipped to its bounds. */
export function toCropLocal(rect: Rect, crop: Rect): Rect {
  const x = Math.max(0, rect.x - crop.x);
  const y = Math.max(0, rect.y - crop.y);
  const right = Math.min(crop.width, rect.x + rect.width - crop.x);
  const bottom = Math.min(crop.height, rect.y + rect.height - crop.y);
  return { x, y, width: Math.max(0, right - x), height: Math.max(0, bottom - y) };
}

// ---------------------------------------------------------------------------
// Pure logic: ref-label selection (given already-extracted live rects, no DOM)
// ---------------------------------------------------------------------------

/**
 * Assigns a small integer label (1..N) to every digest element that (a) has
 * a live rect and (b) falls inside the crop rect — so every label the model
 * sees on the image resolves to a real `ref` already present in the current
 * turn's digest. No new action type or schema: the model still answers with
 * an ordinary click/fill/etc. `ref`, exactly as apply.ts already validates.
 */
export function selectRefLabels(
  digestRefs: readonly string[],
  liveRects: readonly { ref: string; rect: Rect }[],
  crop: Rect,
): RefLabel[] {
  const digestRefSet = new Set(digestRefs);
  const labels: RefLabel[] = [];
  let next = 1;
  for (const { ref, rect } of liveRects) {
    if (!digestRefSet.has(ref)) continue;
    if (!rectsIntersect(rect, crop)) continue;
    labels.push({ label: next, ref, rect });
    next += 1;
  }
  return labels;
}

/**
 * Page-side helper shared by the scan below and addons/assistant/main/electron/look.ts: the transform that takes a point in `win`'s own
 * viewport to the top page's viewport. Identity for the top window; for a same-origin frame, the frame element's
 * content box (past its border and padding) plus any scale on it, composed up the chain of frames.
 */
export const AFFINE_FN = `
    function sbAffineOf(win) {
      const fe = win.frameElement;
      if (!fe) return { sx: 1, sy: 1, tx: 0, ty: 0 };
      const parent = sbAffineOf(fe.ownerDocument.defaultView);
      const fr = fe.getBoundingClientRect();
      const cs = fe.ownerDocument.defaultView.getComputedStyle(fe);
      const sx = fe.offsetWidth > 0 ? fr.width / fe.offsetWidth : 1;
      const sy = fe.offsetHeight > 0 ? fr.height / fe.offsetHeight : 1;
      const x0 = fr.left + ((fe.clientLeft || 0) + (parseFloat(cs.paddingLeft) || 0)) * sx;
      const y0 = fr.top + ((fe.clientTop || 0) + (parseFloat(cs.paddingTop) || 0)) * sy;
      return { sx: parent.sx * sx, sy: parent.sy * sy, tx: parent.tx + parent.sx * x0, ty: parent.ty + parent.sy * y0 };
    }
    function sbMapRect(r, a) {
      return { x: a.tx + a.sx * r.x, y: a.ty + a.sy * r.y, width: r.width * a.sx, height: r.height * a.sy };
    }
`;
