/** What counts as personal text in a screenshot, and the one way text is read for matching. Pure: no Electron. */

// ---------------------------------------------------------------------------
// PII text pattern constants. These exact strings are interpolated directly
// into buildScanScript's in-page regex literals below (`/${EMAIL_PATTERN}/g`
// etc.) — there is exactly one definition of "what counts as PII", not a
// hand-copied duplicate that could drift, and addons/assistant/test/screenshot-redact.test.ts
// exercises these same exported constants directly (building the identical
// `new RegExp(...)` a browser would), not a parallel reimplementation.
// ---------------------------------------------------------------------------

export { DIGITS_PATTERN, EMAIL_PATTERN } from '../../act/pii-patterns.js';
export type { PrivatePattern } from '../../act/private-page.js';
/**
 * Characters that draw nothing: every Default_Ignorable_Code_Point (zero-width and joiners, soft hyphen, bidi marks and
 * isolates, invisible operators, variation selectors, tag characters, Hangul fillers, Mongolian free variation selectors,
 * the musical-symbol format controls, BOM and more) and every other control (Cc) or format (Cf) character, except the
 * ordinary whitespace controls (tab, line feed, vertical tab, form feed, carriage return). A page can put one inside an
 * email or number so no pattern matches while the eye reads it. Some are astral, so this needs the `u` flag.
 */
export const INVISIBLE_PATTERN = '(?![\\t-\\r])[\\p{Default_Ignorable_Code_Point}\\p{Cc}\\p{Cf}]';
/** Characters that end a line inside one text node: NEL, line and paragraph separator and the newlines. */
export const LINE_BREAK_PATTERN = '[\\n\\r\\u0085\\u2028\\u2029]';
/**
 * Characters that leave a blank gap but that NFKC does not turn into a space: tab, vertical tab and form feed, the Ogham
 * space mark, the braille blank and the ideographic half fill space. A phone number can be set with one between its
 * groups (`555<TAB>123<TAB>4567`), which the eye reads as spaces.
 */
export const BLANK_GAP_PATTERN = '[\\t\\v\\f\\u1680\\u2800\\u303f]';
/**
 * The ONE definition of how text is read for matching, as source text so the page scan can inject it and the debugger
 * pass can run the same code (`new Function`). Walks `text` by code point (astral characters are one unit). Invisible
 * characters are dropped; a line break becomes a space (or is dropped when `dropBreaks`, the view an email split by a
 * newline needs); tab, vertical tab, form feed and a few other blank gaps become a space (a run of spaces is one); everything else goes through NFKC, which turns NBSP and the other Unicode spaces into a space and
 * fullwidth digits and the fullwidth @ into ASCII. Returns the cleaned text and, for each UTF-16 unit of it, the start and
 * end offset of the original code point it came from, so a match is drawn at the right place.
 */
export const CLEAN_FN_SOURCE = `function sbClean(text, dropBreaks) {
  const INVISIBLE_ONE = new RegExp(${JSON.stringify('^(?:' + INVISIBLE_PATTERN + ')$')}, 'u');
  const BREAK_ONE = new RegExp(${JSON.stringify('^' + LINE_BREAK_PATTERN + '$')});
  const GAP_ONE = new RegExp(${JSON.stringify('^' + BLANK_GAP_PATTERN + '$')});
  let clean = '';
  const from = [];
  const to = [];
  for (let i = 0; i < text.length; ) {
    const ch = String.fromCodePoint(text.codePointAt(i));
    const next = i + ch.length;
    let out;
    if (BREAK_ONE.test(ch)) out = dropBreaks ? '' : ' ';
    else if (GAP_ONE.test(ch)) out = ' ';
    else if (INVISIBLE_ONE.test(ch)) out = '';
    else out = ch.normalize('NFKC');
    // A run of blank gaps is one space, as the eye reads it; that space covers the whole run in the original text.
    if (out === ' ' && clean.endsWith(' ')) {
      to[to.length - 1] = next;
      i = next;
      continue;
    }
    for (let k = 0; k < out.length; k++) {
      from.push(i);
      to.push(next);
    }
    clean += out;
    i = next;
  }
  return { clean, from, to };
}`;
export const cleanForMatch: (text: string, dropBreaks: boolean) => { clean: string; from: number[]; to: number[] } = new Function(`${CLEAN_FN_SOURCE}; return sbClean;`)() as never;
/** `text` as it is matched: invisible characters dropped, line breaks and Unicode spaces as a space, NFKC. */
export const normalizeForMatch = (text: string, dropBreaks = false): string => cleanForMatch(text, dropBreaks).clean;
/** `text` without the characters that draw nothing. */
export const stripInvisible = (text: string): string => text.replace(new RegExp(INVISIBLE_PATTERN, 'gu'), '');
export const LONGTEXT_MIN_WORDS = 15;
