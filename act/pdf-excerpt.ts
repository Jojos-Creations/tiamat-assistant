/**
 * What a PDF's text looks like in the digest's excerpt. The browser's PDF viewer draws pages on a canvas, so the
 * page's own text is empty; the text layer is read from the file (addons/assistant/main/electron/pdf-digest.ts) and laid out here, page by page.
 */

import { EXCERPT_GOAL_CHARS, EXCERPT_VIEW_CHARS, goalKeywords } from './digest.js';

const squash = (s: string): string => s.replace(/\s+/g, ' ').trim();

/**
 * The excerpt for a PDF: its first pages up to the view size, then, when the goal's words occur further on, a window
 * of text around the first place they do (a long report has its answer far from page 1).
 */
export function pdfExcerpt(pages: string[], goal?: string): string {
  const marked = pages.map((text, i) => `[page ${i + 1}] ${squash(text)}`);
  const whole = marked.join(' ');
  const head = whole.slice(0, EXCERPT_VIEW_CHARS);
  if (whole.length <= EXCERPT_VIEW_CHARS) return head;
  const lower = whole.toLowerCase();
  const at = goalKeywords(goal)
    .map((w) => lower.indexOf(w, EXCERPT_VIEW_CHARS))
    .filter((i) => i >= 0)
    .sort((a, b) => a - b)[0];
  const more = '[the PDF continues; the text above is its first part]';
  if (at === undefined) return `${head} ${more}`;
  const from = Math.max(EXCERPT_VIEW_CHARS, at - 150);
  return `${head} [...] ${whole.slice(from, from + EXCERPT_GOAL_CHARS)} ${more}`;
}
