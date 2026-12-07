/** A frame's text added to the page excerpt, split out of digest.ts. */
import { EXCERPT_CHARS } from './digest.js';
import { cleanFrameText, EXCERPT_NOTES } from './app-markers.js'; import { beforeClose } from './close-join.js';

/** The budget for one frame's text in the excerpt: a screenful when the page has other things to say, much more when the frame is most of the page. */
export const FRAME_EXCERPT_CHARS = 500;
export const FRAME_EXCERPT_BIG_CHARS = 4000;
export const FRAME_TEXT_CONTINUES = EXCERPT_NOTES.frameContinues;

/**
 * The page excerpt with a frame's text added after it, within EXCERPT_CHARS. The frame's text is cut at a budget and a
 * cut is always said so, so a list drawn in a frame (cards, results) is never taken for the whole of it. A frame whose
 * text is at least twice the page's own is most of the page (an embedded document or app) and gets the bigger budget.
 */
export function withFrameText(excerpt: string, host: string, frameText: string): string {
  const text = beforeClose(cleanFrameText(frameText).trim());
  if (!text || excerpt.length >= EXCERPT_CHARS) return excerpt;
  const head = `${excerpt}${EXCERPT_NOTES.frameText}${host}: `;
  const tail = ']';
  const room = EXCERPT_CHARS - head.length - tail.length;
  const wanted = text.length >= 2 * excerpt.trim().length ? FRAME_EXCERPT_BIG_CHARS : FRAME_EXCERPT_CHARS;
  const budget = Math.min(wanted, room);
  if (budget <= FRAME_TEXT_CONTINUES.length) return excerpt;
  if (text.length <= budget) return `${head}${text}${tail}`;
  return `${head}${text.slice(0, budget - FRAME_TEXT_CONTINUES.length)}${FRAME_TEXT_CONTINUES}${tail}`;
}
