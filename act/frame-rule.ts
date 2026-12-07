/**
 * Which frames' text reaches the model. Text of a frame from another site is kept when the frame's site is the one the
 * run is on or one it names, or when the frame is most of what the person sees (an embedded document or app). A small
 * frame from another site (an ad, a widget, a comment box) gives its controls, not its words.
 */
import type { DigestElement } from './types.js';
import { type Granularity, siteOf, type SiteKey } from './site-boundary.js';

/** A frame covering at least this share of the viewport is an embedded page, not an add-on. */
export const FRAME_BIG_SHARE = 0.25;
/** Control names, values and notes of a small frame from another site are cut to this. */
export const SMALL_FRAME_FIELD_CHARS = 40;

/** What the top page says about the frames it holds: its viewport, and each frame's address and box. */
export type FrameBoxes = { width: number; height: number; boxes: { src: string; w: number; h: number }[] };

const size = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(100_000, v)) : 0);
const withoutHash = (url: string): string => url.split('#')[0] as string;

/** The frame boxes in the digest script's JSON (page-controlled), cut to numbers and strings of a sane size. */
export function readFrameBoxes(raw: unknown): FrameBoxes {
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }
  }
  const d = typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
  const view = Array.isArray(d.viewport) ? d.viewport : [];
  const boxes = (Array.isArray(d.frameBoxes) ? d.frameBoxes.slice(0, 40) : []).flatMap((b) => {
    if (typeof b !== 'object' || b === null) return [];
    const box = b as Record<string, unknown>;
    return typeof box.src === 'string' ? [{ src: box.src.slice(0, 2048), w: size(box.w), h: size(box.h) }] : [];
  });
  return { width: size(view[0]), height: size(view[1]), boxes };
}

/**
 * The share of the viewport the frame at `frameUrl` covers, by the top page's own box for it. Several boxes for one
 * address take the smallest, and a frame the top page does not list (one nested deeper, or redirected) has none.
 */
export function frameCoverage(boxes: FrameBoxes, frameUrl: string): number {
  const area = boxes.width * boxes.height;
  if (!area) return 0;
  const mine = boxes.boxes.filter((b) => b.src && withoutHash(b.src) === withoutHash(frameUrl));
  if (!mine.length) return 0;
  return Math.min(...mine.map((b) => (b.w * b.h) / area));
}

/** Whether a frame's text is kept: its site is `current` or in `named`, or it covers `FRAME_BIG_SHARE` of the viewport. */
export function keepsFrameText(frame: { url: string; coverage: number }, run: { granularity: Granularity; guarded?: ReadonlySet<string>; current: SiteKey | null; named: ReadonlySet<SiteKey> }): boolean {
  const site = siteOf(frame.url, run.granularity, run.guarded);
  if (site !== null && (site === run.current || run.named.has(site))) return true;
  return frame.coverage >= FRAME_BIG_SHARE;
}

/** A control of a small frame from another site, its words cut short. */
export function clipSmallFrameControl(e: DigestElement): DigestElement {
  const cut = (s: string | undefined): string | undefined => (s === undefined ? s : s.slice(0, SMALL_FRAME_FIELD_CHARS));
  const out: DigestElement = { ...e, name: e.name.slice(0, SMALL_FRAME_FIELD_CHARS) };
  for (const key of ['value', 'state', 'section', 'row', 'reveal'] as const) {
    const v = cut(e[key]);
    if (v !== undefined) out[key] = v;
  }
  return out;
}
