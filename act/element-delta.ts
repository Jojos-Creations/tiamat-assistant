/**
 * One page's element list is sent once and then read from Anthropic's prompt cache: a later turn on the same page
 * repeats that list byte for byte and adds only what changed since. The list is most of a turn's size, and most
 * actions (opening a menu, typing in a box) change little of it.
 */

import type { DigestElement } from './types.js';
import { elementLines, MAX_ELEMENT_LINES_CHARS } from './element-lines.js';
import { PROMPT_LINES as L } from './app-markers.js';

/** The elements a turn lists: a hidden one is listed only with the control that opens it, since nothing else can be done with it. */
export const listed = (elements: DigestElement[]): DigestElement[] => elements.filter((e) => e.visible || e.reveal !== undefined);

/** The page a run's later turns are described against: its URL and the elements as first listed. */
export interface PageBase {
  url: string;
  elements: DigestElement[];
}

export interface ElementDelta {
  /** On the page now and not in the base list, or hidden there and shown now: what the actions since have opened. */
  shown: DigestElement[];
  /** In both, with a different line now. */
  changed: DigestElement[];
  /** Refs of the base list that are no longer on the page. */
  gone: string[];
}

function line(e: DigestElement): string {
  const { section: _section, ...rest } = e;
  return elementLines([rest], Infinity)[0] ?? '';
}

export function elementDelta(base: DigestElement[], now: DigestElement[]): ElementDelta {
  const before = new Map(listed(base).map((e) => [e.ref, e]));
  const delta: ElementDelta = { shown: [], changed: [], gone: [] };
  const still = new Set<string>();
  for (const e of listed(now)) {
    const was = before.get(e.ref);
    still.add(e.ref);
    if (!was || (!was.visible && e.visible)) delta.shown.push(e);
    else if (line(was) !== line(e)) delta.changed.push(e);
  }
  for (const ref of before.keys()) if (!still.has(ref)) delta.gone.push(ref);
  return delta;
}

const chars = (lines: string[]): number => lines.reduce((n, l) => n + l.length + 1, 0);
/** A delta larger than this share of the base list costs more to send than a fresh list is worth keeping the old one for. */
const MAX_DELTA_SHARE = 0.4;

/**
 * The base for this turn: the one before, while the run is on the same page, its list fits a turn whole and little of
 * it has changed; otherwise the page as it is now.
 */
export function pageBase(prev: PageBase | undefined, url: string, elements: DigestElement[]): PageBase {
  const fresh = { url, elements };
  if (!prev || prev.url !== url || prev.elements === elements) return fresh;
  // A list too long to send whole is cut differently as the page changes, so it would not stay the same bytes.
  if (chars(elementLines(listed(prev.elements), Infinity)) > MAX_ELEMENT_LINES_CHARS) return fresh;
  const d = elementDelta(prev.elements, elements);
  const deltaChars = chars(elementLines([...d.shown, ...d.changed], Infinity)) + d.gone.length * 8;
  return deltaChars > chars(elementLines(listed(prev.elements))) * MAX_DELTA_SHARE ? fresh : prev;
}

/** Element lines as one piece for `wrap` to fence; none at all when there are none, as before fencing. */
const block = (lines: string[], wrap: (t: string) => string): string[] => (lines.length ? [wrap(lines.join('\n'))] : []);

/** The message's opening block: a page's elements as first listed. */
export const elementListText = (base: DigestElement[], wrap = (t: string) => t): string => [L.elementsFirst, ...block(elementLines(listed(base)), wrap)].join('\n');

/** The lines that bring the base list up to the page as it is now. */
export function deltaLines(base: DigestElement[], now: DigestElement[], wrap = (t: string) => t): string[] {
  if (base === now) return [L.elementsNow];
  const d = elementDelta(base, now);
  if (!d.shown.length && !d.changed.length && !d.gone.length) return [L.elementsSame];
  const lines: string[] = [L.elementsChanged];
  if (d.shown.length) lines.push(L.newlyShown, ...block(elementLines(d.shown, Infinity), wrap));
  if (d.changed.length) lines.push(L.changed, ...block(elementLines(d.changed, Infinity), wrap));
  if (d.gone.length) lines.push(`${L.gone} ${d.gone.map((r) => `ref=${r}`).join(', ')}`);
  return [...lines, L.unchanged];
}
