/** How a turn lists the page's elements for the model, within a size budget. */

import type { DigestElement } from './types.js';

/**
 * The most characters of element lines one turn sends. A long page's 200 controls with long names, values and table
 * rows can otherwise make one turn several times the size of an ordinary one, and every turn of the run pays it again.
 */
export const MAX_ELEMENT_LINES_CHARS = 16_000;
/** Field lengths an element line is cut to when the list is over MAX_ELEMENT_LINES_CHARS, before any element is left out. */
const SHORT_NAME = 100;
const SHORT_VALUE = 150;
const SHORT_ROW = 100;
export const clip = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max - 1)}\u2026`);

function elementLine(e: DigestElement, short: boolean): string {
  const name = short ? clip(e.name, SHORT_NAME) : e.name;
  const value = e.value !== undefined ? ` value=${JSON.stringify(short ? clip(e.value, SHORT_VALUE) : e.value)}` : '';
  const state = e.state ? ` ${e.state}` : '';
  const unlabelled = `${e.unlabelled ? ' unlabelled' : ''}${e.picture ? ' picture' : ''}`;
  const row = e.row ? ` row=${JSON.stringify(short ? clip(e.row, SHORT_ROW) : e.row)}` : '';
  const frame = e.frame ? ` frame=${JSON.stringify(e.frame)}` : '';
  const hidden = e.visible ? '' : ` hidden${e.reveal ? ` (opened by ${e.reveal.replace(/^ref /, 'ref=')})` : ''}`;
  const disabled = e.enabled ? '' : ' disabled';
  return `- ref=${e.ref} ${e.role} ${JSON.stringify(name)}${value}${state}${unlabelled}${row}${frame}${hidden}${disabled}`;
}

function renderElements(elements: DigestElement[], short: boolean): string[] {
  const lines: string[] = [];
  let section: string | undefined;
  for (const e of elements) {
    // A heading line each time the block changes, rather than repeating it on every element.
    if (e.section && e.section !== section) lines.push(`  under heading ${JSON.stringify(e.section)}:`);
    section = e.section;
    lines.push(elementLine(e, short));
  }
  return lines;
}

const size = (lines: string[]): number => lines.reduce((n, l) => n + l.length + 1, 0);

/**
 * The element lines for one turn, within `budget` characters: long fields are cut first, then hidden elements leave
 * from the end of the list, then visible ones, and a closing note says how many were left out.
 */
export function elementLines(elements: DigestElement[], budget = MAX_ELEMENT_LINES_CHARS): string[] {
  const full = renderElements(elements, false);
  if (size(full) <= budget) return full;
  const kept = [...elements];
  let lines = renderElements(kept, true);
  // Each line is at most a few hundred characters once cut, so dropping one at a time ends quickly.
  while (kept.length && size(lines) > budget) {
    let drop = -1;
    for (let i = kept.length - 1; i >= 0; i--) if (kept[i]?.visible === false) { drop = i; break; }
    kept.splice(drop >= 0 ? drop : kept.length - 1, 1);
    lines = renderElements(kept, true);
  }
  const left = elements.length - kept.length;
  if (left) lines.push(`  [${left} more element${left === 1 ? '' : 's'} not listed to keep this turn small: scroll, or read a section, to reach them]`);
  return lines;
}
