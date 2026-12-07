/** The page's digest with its frames' controls and text merged in, and every control left out counted. */
import type { ActionDigest, DigestElement } from './types.js';
import { MAX_DIGEST_ELEMENTS } from './digest.js';
import { clipSmallFrameControl } from './frame-rule.js';
import { withFrameText } from './frame-text.js';

/** Controls taken from frames in all; the rest of a frame's are counted, not listed. */
export const MAX_FRAME_ELEMENTS = 60;

export function withoutKeep(e: DigestElement): DigestElement {
  const { keep: _keep, ...rest } = e;
  return rest;
}

/** The page's controls that stay when a frame's take `room` from the list: the highest `keep` go first (the later one on a tie). */
export function cutForFrames(elements: DigestElement[], room: number): DigestElement[] {
  if (elements.length <= room) return elements;
  const drop = new Set(
    elements
      .map((e, i) => ({ i, k: e.keep ?? 0 }))
      .sort((a, b) => b.k - a.k || b.i - a.i)
      .slice(0, elements.length - Math.max(0, room))
      .map((x) => x.i),
  );
  return elements.filter((_, i) => !drop.has(i));
}

/**
 * The top page's digest with each frame's controls (past the page's own refs, up to MAX_FRAME_ELEMENTS) and text added.
 * `omittedElements` is the page's own count, plus the page's controls cut to make room for frames', plus every frame
 * control not listed and the count each frame reported for its own window.
 */
export function mergeFrames(top: ActionDigest, frames: { host: string; digest: ActionDigest | null; keepText: boolean }[]): ActionDigest {
  const seen = new Set(top.elements.map((e) => e.ref));
  const extra: DigestElement[] = [];
  let frameCut = 0;
  let excerpt = top.excerpt;
  for (const { host, digest, keepText } of frames) {
    if (!digest) continue;
    for (const e of digest.elements) {
      // An element the top page already listed (a same-origin frame inside this one) keeps its ref and place.
      if (seen.has(e.ref)) continue;
      if (extra.length >= MAX_FRAME_ELEMENTS) {
        frameCut += 1;
        continue;
      }
      seen.add(e.ref);
      extra.push({ ...(keepText ? withoutKeep(e) : clipSmallFrameControl(withoutKeep(e))), frame: host });
    }
    frameCut += digest.omittedElements ?? 0;
    // A frame's text is added after the page's; a cut is marked, and a frame that is most of the page gets a bigger share.
    if (keepText) excerpt = withFrameText(excerpt, host, digest.excerpt);
  }
  const topShown = cutForFrames(top.elements, MAX_DIGEST_ELEMENTS - extra.length);
  const omitted = (top.omittedElements ?? 0) + (top.elements.length - topShown.length) + frameCut;
  const { omittedElements: _was, ...topRest } = top;
  return { ...topRest, excerpt, elements: [...topShown.map(withoutKeep), ...extra], ...(omitted > 0 ? { omittedElements: omitted } : {}) };
}
