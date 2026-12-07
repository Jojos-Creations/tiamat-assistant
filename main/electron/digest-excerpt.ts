/**
 * The excerpt step of the digest: the page's visible text as parts (lines, item places, dates, text near the goal's
 * words, what an action brought onto the page), never the finished excerpt: the host writes every note and mark itself
 * (addons/assistant/act/excerpt-parts.ts). Page-side code in a string; the main frame runs it in an isolated world
 * (excerptScriptFor), a frame's copy inline in the digest script.
 */
import { EXCERPT_GOAL_CHARS, EXCERPT_NEW_CHARS, EXCERPT_VIEW_CHARS, goalKeywords } from '../../act/digest.js';
import { DATETIMES_FN } from './digest-datetimes.js';
import { TABLE_ROWS_FN } from './digest-table-rows.js';
import { NUMBER_ITEMS_FN } from './digest-item-numbers.js';
import { VISIBLE_TEXT_FN, WALK_MAX_MS, WALK_MAX_NODES } from './digest-visible-text.js';

/** The attribute the digest puts on the elements an action brought onto the page, for the excerpt step to read. */
export const FRESH_ATTR = 'data-sb-fresh';

/** `sbExcerptParts(goalWords)`: needs the walk, the item numbering and the dates helpers beside it. */
export const EXCERPT_FN = `function sbExcerptParts(GOAL_WORDS) {
  const walked = sbWalkVisible(document.documentElement, { nodes: ${WALK_MAX_NODES}, ms: ${WALK_MAX_MS} });
  const visible = (el) => {
    const span = walked.spans.get(el);
    return span ? walked.text.slice(span[0], span[1]) : '';
  };
  // The page's visible text a line at a time, so each line's start is known: the excerpt starts at a line's start, not mid-heading.
  const lines = walked.text.split('\\n').map((l) => l.replace(/\\s+/g, ' ').trim()).filter(Boolean);
  ${NUMBER_ITEMS_FN}
  ${TABLE_ROWS_FN}
  ${DATETIMES_FN}
  let marks = [];
  let dates = [];
  try {
    if (document.body) marks = sbNumberItems(lines, document.body, visible);
    dates = sbNoteDatetimes(lines);
  } catch (e) { /* the numbers and dates are a help: a page that defeats them is read without */ }
  // The text the user would see, from the top of the viewport down, so a scroll or an in-page link moves the excerpt
  // along with the page instead of repeating its first lines. The start is the text under the top of the screen
  // (skipping fixed and sticky bars), located in the page's text at the occurrence nearest where the scroll says it should be.
  const lineStarts = [];
  let pageText = '';
  for (const line of lines) {
    lineStarts.push(pageText ? pageText.length + 1 : 0);
    pageText = pageText ? pageText + ' ' + line : line;
  }
  let from = 0;
  if (window.scrollY > 0 && document.body) {
    const pinned = (el) => {
      for (; el && el !== document.body; el = el.parentElement) {
        const position = getComputedStyle(el).position;
        if (position === 'fixed' || position === 'sticky') return true;
      }
      return false;
    };
    const guess = (pageText.length * window.scrollY) / document.documentElement.scrollHeight;
    // From the very top edge down: text in the first tenth of the screen (a heading, a signature just
    // under a jump target) is on screen and must not be skipped.
    for (let y = 4; y < innerHeight; y += Math.max(12, innerHeight * 0.06)) {
      const range = document.caretRangeFromPoint(innerWidth / 2, y);
      const n = range && range.startContainer;
      if (!n || n.nodeType !== Node.TEXT_NODE) continue;
      const text = n.nodeValue.replace(/\\s+/g, ' ').trim();
      if (text.length < 3 || pinned(n.parentElement)) continue;
      let best = -1;
      for (let at = pageText.indexOf(text); at >= 0; at = pageText.indexOf(text, at + 1)) {
        if (best < 0 || Math.abs(at - guess) < Math.abs(best - guess)) best = at;
      }
      if (best >= 0) {
        from = best;
        break;
      }
    }
    if (!from) from = Math.floor(guess);
  }
  // Start a little before the first visible text, at a word edge: the heading or signature a section opens
  // with is usually just above the top of the screen.
  let textStart = from;
  if (textStart > 0) {
    textStart = Math.max(0, textStart - 160);
    const space = pageText.indexOf(' ', textStart);
    textStart = space >= 0 && space < from ? space + 1 : textStart;
    // Back to the start of the line it falls in, when that is close: a panel's heading ("Yieldmo for Tech
    // Partners") cut to "Partners" loses what the panel is.
    let line = 0;
    while (line + 1 < lineStarts.length && lineStarts[line + 1] <= textStart) line += 1;
    if (lineStarts.length && textStart - lineStarts[line] <= 200) {
      textStart = lineStarts[line];
      // A short line just above is the heading of what follows ("Yieldmo for Publishers").
      if (line > 0 && textStart - lineStarts[line - 1] <= 81) textStart = lineStarts[line - 1];
    }
  }
  const viewEnd = Math.min(pageText.length, textStart + ${EXCERPT_VIEW_CHARS});
  // Text elsewhere on a long page that mentions the goal's words most (rarer words count for more): the
  // answer to "which version added strict" is a note at the end of an entry the screen has not reached.
  const goalWindow = () => {
    if (!GOAL_WORDS.length || pageText.length <= ${EXCERPT_VIEW_CHARS}) return '';
    const lower = pageText.toLowerCase();
    const weight = {};
    for (const w of GOAL_WORDS) {
      let count = 0;
      for (let at = lower.indexOf(w); at >= 0 && count < 500; at = lower.indexOf(w, at + w.length)) count += 1;
      if (count) weight[w] = 1 / Math.log2(2 + count);
    }
    const present = Object.keys(weight);
    if (!present.length) return '';
    const win = ${EXCERPT_GOAL_CHARS};
    let bestAt = -1;
    let bestScore = 0;
    for (let at = 0; at < lower.length; at += win / 4) {
      if (at + win > textStart && at < viewEnd) continue;
      const chunk = lower.slice(at, at + win);
      let score = 0;
      let distinct = 0;
      for (const w of present) {
        if (chunk.includes(w)) {
          score += weight[w];
          distinct += 1;
        }
      }
      if (distinct < Math.min(2, present.length)) continue;
      // Near the viewport wins a tie.
      score -= Math.abs(at - textStart) / (lower.length * 1000);
      if (score > bestScore) {
        bestScore = score;
        bestAt = at;
      }
    }
    if (bestAt < 0) return '';
    let a = bestAt;
    let b = Math.min(pageText.length, bestAt + win);
    const sp = pageText.indexOf(' ', a);
    if (a > 0 && sp >= 0 && sp < a + 40) a = sp + 1;
    const ep = pageText.lastIndexOf(' ', b);
    if (b < pageText.length && ep > a + win / 2) b = ep;
    return pageText.slice(a, b);
  };

  const slice = [];
  const placed = new Map();
  for (let k = 0; k < lines.length; k++) {
    const begin = lineStarts[k];
    const end = begin + lines[k].length;
    if (end <= textStart) continue;
    if (begin >= viewEnd) break;
    placed.set(k, [slice.length, begin >= textStart]);
    slice.push(pageText.slice(Math.max(begin, textStart), Math.min(end, viewEnd)));
  }
  const view = slice.join(' ');

  // Text in elements the last action brought onto the page: the digest marked them, and a hidden one has no span.
  const marked = Array.from(document.querySelectorAll('[${FRESH_ATTR}]'));
  for (const el of marked) el.removeAttribute('${FRESH_ATTR}');
  let fresh = '';
  let words = false;
  for (const el of marked) {
    const t = visible(el).replace(/\\s+/g, ' ').trim();
    if (t.length < 2 || view.includes(t)) continue;
    words = words || /\\p{L}{2}/u.test(t);
    fresh = fresh ? fresh + ' ' + t : t;
    if (fresh.length >= ${EXCERPT_NEW_CHARS}) break;
  }
  // Bare figures alone ($1.8M, 42) are a live number redrawn; beside words, they are part of what was opened.
  fresh = words ? fresh.slice(0, ${EXCERPT_NEW_CHARS}) : '';
  return {
    lines: slice,
    rows: sbTableRows(visible),
    marks: marks.filter(([k]) => placed.has(k) && placed.get(k)[1]).map(([k, n]) => [placed.get(k)[0], n]),
    dates: dates.filter(([k]) => placed.has(k)).map(([k, shown, value]) => [placed.get(k)[0], shown.slice(0, 200), value]),
    more: viewEnd < pageText.length,
    fresh,
    elsewhere: goalWindow(),
    cut: walked.cut,
  };
}`;

/** The excerpt step as a script for the isolated world: the parts as JSON. */
export function excerptScriptFor(goal?: string): string {
  return `(() => {
  ${VISIBLE_TEXT_FN}
  ${EXCERPT_FN}
  return JSON.stringify(sbExcerptParts(${JSON.stringify(goalKeywords(goal))}));
})()`;
}
