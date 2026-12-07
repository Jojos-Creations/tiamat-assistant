import type { ActionDigest, DigestElement } from './types.js';
import { cap, clampElement, MAX_URL } from './digest-element.js';
import { clampLinks } from './digest-links.js';
import { buildExcerpt } from './excerpt-parts.js';
import { clampRows } from './row-parts.js';
import { EXCERPT_GOAL_CHARS, EXCERPT_NEW_CHARS, EXCERPT_VIEW_CHARS } from './excerpt-sizes.js';

export const MAX_DIGEST_ELEMENTS = 200;
const MAX_TITLE = 300;
export { EXCERPT_GOAL_CHARS, EXCERPT_NEW_CHARS, EXCERPT_VIEW_CHARS };
/** How much of a section the `read` action returns: about a screen and a half, so a long answer fits and a long section does not flood the turn. */
export const READ_SECTION_CHARS = 3000;
/** The room the host's own writing takes on top of the text: item places, dates, and the notes. */
export const EXCERPT_MARKUP_CHARS = 700;
export const EXCERPT_CHARS = EXCERPT_VIEW_CHARS + EXCERPT_GOAL_CHARS + EXCERPT_NEW_CHARS + EXCERPT_MARKUP_CHARS;

const GOAL_STOPWORDS = new Set(
  ('find report tell give show list open search using use from with that this the and for are was were has have had into your its their about then than also ' +
    'first last three two one four five what which when where who how many much does did doing can could would should please official officially according ' +
    'page pages site website docs doc documentation answer return result results').split(' '),
);

/** The words of a goal worth looking for in the page's text: lower case, three letters or more, no filler. At most 12. */
export function goalKeywords(goal: string | undefined): string[] {
  if (!goal) return [];
  const words = goal.toLowerCase().match(/[a-z0-9][a-z0-9_.+-]*[a-z0-9]|[a-z0-9]/g) ?? [];
  const out: string[] = [];
  for (const w of words) {
    const word = w.replace(/^[._+-]+|[._+-]+$/g, '');
    if (word.length < 3 || GOAL_STOPWORDS.has(word) || out.includes(word)) continue;
    out.push(word);
    if (out.length >= 12) break;
  }
  return out;
}
/**
 * The goal as the digest matches control names against it: lower case, spaces collapsed, curly quotes made straight.
 * A control whose whole name appears in it ("open the Company menu") is one the goal names.
 */
export function goalText(goal: string | undefined): string {
  return (goal ?? '').toLowerCase().replace(/[\u201c\u201d\u00ab\u00bb\u300c\u300d]/g, '"').replace(/\s+/g, ' ').trim().slice(0, 600);
}
/** At most this many controls outside the element window are listed because the goal names them. */
export const MAX_GOAL_NAMED = 8;
/** Characters of table rows one digest carries, so a long table costs no more than a screenful of rows. */
const ROW_BUDGET = 4000;
/** Headings listed in the outline, and how much of each is kept. */
export const MAX_OUTLINE = 60;
export const MAX_OUTLINE_TEXT = 80;

/**
 * The digest script runs in the page's own world, so its JSON is page-controlled: re-shape it field by field,
 * cap counts and lengths, and take the url from the browser rather than from the page. The excerpt is written here
 * from the text parts (`options.parts` when the caller read them in another world, else the script's own).
 */
export function clampDigest(raw: unknown, pageUrl: string, options: { parts?: unknown } = {}): ActionDigest {
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }
  }
  const d = typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
  const elements: DigestElement[] = [];
  // Controls past the cap are counted, not silently lost: the model is told how many it was not shown.
  let omitted = 0;
  const parts = 'parts' in options ? options.parts : d.parts;
  const rowByRef = new Map(clampRows(parts).flatMap((r) => r.refs.map((ref) => [ref, r] as const)));
  const rowsShown = new Set<unknown>();
  let rowBudget = ROW_BUDGET;
  if (Array.isArray(d.elements)) {
    for (const item of d.elements) {
      if (elements.length >= MAX_DIGEST_ELEMENTS) {
        omitted += 1;
        continue;
      }
      const ref = typeof item === 'object' && item !== null ? (item as Record<string, unknown>).ref : null;
      const row = typeof ref === 'string' ? rowByRef.get(ref) : undefined;
      // A control's row is the first one named for it, once, while the budget lasts; the page's own copy is never read.
      const own = typeof item === 'object' && item !== null ? { ...(item as Record<string, unknown>), row: undefined } : item;
      const el = clampElement(row && !rowsShown.has(row) && rowBudget > 0 ? { ...(own as Record<string, unknown>), row: row.text } : own);
      if (el) {
        if (el.row && el.row === el.name) delete el.row;
        if (el.row) {
          rowsShown.add(row);
          rowBudget -= el.row.length;
        }
        elements.push(el);
      }
    }
  }
  // The script's own count of controls its window left out; page-controlled, so a whole number in a sane range or nothing.
  if (typeof d.omitted === 'number' && Number.isFinite(d.omitted)) omitted += Math.max(0, Math.min(1_000_000, Math.round(d.omitted)));
  const outline = Array.isArray(d.outline)
    ? d.outline.flatMap((h) => (typeof h === 'string' && h.trim() ? [h.slice(0, MAX_OUTLINE_TEXT)] : [])).slice(0, MAX_OUTLINE)
    : [];
  return {
    url: pageUrl.slice(0, MAX_URL),
    title: cap(d.title, MAX_TITLE) ?? '',
    excerpt: buildExcerpt(parts).slice(0, EXCERPT_CHARS),
    ...(outline.length ? { outline } : {}),
    elements,
    ...(omitted > 0 ? { omittedElements: omitted } : {}),
    ...(Array.isArray(d.links) ? { links: clampLinks(d.links) } : {}),
  };
}
