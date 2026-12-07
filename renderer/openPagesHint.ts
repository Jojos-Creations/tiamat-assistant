/** Whether a goal speaks of the pages the person has open, so the panel can remind them to tick the ones the Assistant may read. */

const MENTIONS = [
  /\b(these|those|my|all my|all of my)\s+(open\s+)?(pages|tabs|panels)\b/i,
  /\bpages?\s+(i\s+have|i've|that\s+i\s+have|i\s+got)\s+open\b/i,
  /\bopen\s+(pages|tabs|panels)\b/i,
  /\b(this|that)\s+(list|comparison)\s+of\s+(pages|tabs)\b/i,
];

/** True when `goal` mentions open pages. It only decides whether to show a hint: it never ticks anything. */
export function mentionsOpenPages(goal: string): boolean {
  return MENTIONS.some((re) => re.test(goal));
}
