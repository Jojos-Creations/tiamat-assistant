/**
 * The page's excerpt, written here from the parts the digest script returns. The script is page-side code and its
 * JSON is the page's to shape, so every string is re-cleaned, every number re-checked, and every note and mark is
 * written by this module after the page's own copies are gone.
 */
import { cleanPageText, cleanPageTextAt, EXCERPT_NOTES, ITEM_MARK_OPEN } from './app-markers.js';
import { beforeClose } from './close-join.js';
import { EXCERPT_GOAL_CHARS, EXCERPT_NEW_CHARS, EXCERPT_VIEW_CHARS } from './excerpt-sizes.js';

/** Pieces of page text one excerpt may be built from. */
const MAX_LINES = 2000;
const MAX_MARKS = 600;
const MAX_DATES = 12;
const MAX_SHOWN = 200;
/** The most a repeated list is numbered to; the script counts at most 500 items. */
const MAX_ITEM_NUMBER = 100_000;
const DATE_VALUE = /^\d{4}-\d{2}-\d{2}[\dT:.+\- Z]*$/i;

type Parts = {
  lines: string[];
  marks: [number, number][];
  dates: [number, string, string][];
  more: boolean;
  cut: boolean;
  fresh: string;
  elsewhere: string;
};

const isIndex = (v: unknown, limit: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < limit;

/** The parts as far as they have the right shape and size; null when they have none. */
function clampParts(raw: unknown): Parts | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const p = raw as Record<string, unknown>;
  const lines: string[] = [];
  let room = EXCERPT_VIEW_CHARS;
  for (const line of Array.isArray(p.lines) ? p.lines.slice(0, MAX_LINES) : []) {
    if (typeof line !== 'string' || room <= 0) break;
    lines.push(line.slice(0, room));
    room -= line.length + 1;
  }
  const marks: [number, number][] = [];
  for (const m of Array.isArray(p.marks) ? p.marks.slice(0, MAX_MARKS) : []) {
    if (Array.isArray(m) && isIndex(m[0], lines.length) && isIndex(m[1], MAX_ITEM_NUMBER) && m[1] > 0) marks.push([m[0], m[1]]);
  }
  const dates: [number, string, string][] = [];
  for (const d of Array.isArray(p.dates) ? p.dates.slice(0, MAX_DATES) : []) {
    if (Array.isArray(d) && isIndex(d[0], lines.length) && typeof d[1] === 'string' && typeof d[2] === 'string' && d[2].length <= 40 && DATE_VALUE.test(d[2])) {
      dates.push([d[0], d[1].slice(0, MAX_SHOWN), d[2]]);
    }
  }
  const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');
  return {
    lines,
    marks,
    dates,
    more: p.more === true,
    cut: p.cut === true,
    fresh: text(p.fresh, EXCERPT_NEW_CHARS),
    elsewhere: text(p.elsewhere, EXCERPT_GOAL_CHARS),
  };
}

const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** The lines cleaned together, so a forgery that runs across a line break is still cut, each line's own part of the result. */
function cleanLines(lines: string[]): string[] {
  const starts: number[] = [];
  let at = 0;
  for (const line of lines) {
    starts.push(at);
    at += line.length + 1;
  }
  const { text, origin } = cleanPageTextAt(lines.join('\n'));
  // Where each line starts in the cleaned text: the kept characters that came before it.
  const cut = starts.map((start) => {
    let lo = 0;
    let hi = origin.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((origin[mid] as number) < start) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  });
  return cut.map((from, i) => text.slice(from, i + 1 < cut.length ? (cut[i + 1] as number) : text.length));
}

/**
 * The excerpt for `raw` parts: the visible lines with the page's own notes and tags removed, then the item places,
 * dates and notes this module writes. Each place and date belongs to the line it was found on, whatever the cleaning
 * cut around it.
 */
export function buildExcerpt(raw: unknown): string {
  const parts = clampParts(raw);
  if (!parts) return '';
  const marks = new Map(parts.marks);
  const text: string[] = [];
  cleanLines(parts.lines).forEach((cleaned, i) => {
    let line = oneLine(cleaned);
    if (!line) return;
    for (const [at, shown, value] of parts.dates) {
      const words = oneLine(cleanPageText(shown));
      if (at === i && words && line.includes(words)) line = line.replace(words, () => `${words}${EXCERPT_NOTES.datetime}${value}]`);
    }
    const n = marks.get(i);
    text.push(n ? `${ITEM_MARK_OPEN}${n}] ${line}` : line);
  });
  let excerpt = text.join(' ');
  if (parts.more) excerpt += EXCERPT_NOTES.pageContinues;
  if (parts.cut) excerpt += EXCERPT_NOTES.walkCut;
  const fresh = beforeClose(oneLine(cleanPageText(parts.fresh)));
  if (fresh) excerpt += `${EXCERPT_NOTES.newlyShown}${fresh}]`;
  const elsewhere = beforeClose(oneLine(cleanPageText(parts.elsewhere)));
  if (elsewhere) excerpt += `${EXCERPT_NOTES.elsewhere}${elsewhere}]`;
  return excerpt;
}
