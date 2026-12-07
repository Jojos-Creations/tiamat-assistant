/**
 * The ways a name can be read as comparable text. A page can hide a step word behind characters that carry no letter, and
 * whether such a character glued two words together or split one is not knowable, so a name is read both ways.
 */

/** Format characters that carry no letter: soft hyphen, zero-width and direction marks, word joiner, BOM, bidi embeddings. */
const INVISIBLE = /[\u00ad\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/g;
/** True hyphens only: the en and em dash stay, because an unspaced one separates two clauses ("Order history—Pay now"). */
const HYPHENS = /[\u2010-\u2012]/g;

/**
 * A name made comparable: compatibility forms folded (full-width and styled letters), invisible characters replaced by
 * `invisibleAs`, hyphen look-alikes one hyphen, every run of space characters one space. For matching only: folding turns
 * "$19⁹⁹" into "$1999", so a name shown to a person is not this. It never changes a letter's script.
 */
export function normalizeName(s: string, invisibleAs: '' | ' ' = ''): string {
  return s.normalize('NFKC').replace(INVISIBLE, invisibleAs).replace(HYPHENS, '-').replace(/\s+/g, ' ').trim();
}

/**
 * Every reading of a name that matching must try: as shown with only its spaces collapsed, then normalised with invisible
 * characters deleted, then normalised with them as spaces. Empty when the name has no text.
 */
export function readingsOf(s: string): string[] {
  const shown = s.replace(/\s+/g, ' ').trim();
  return [...new Set([shown, normalizeName(s), normalizeName(s, ' ')])].filter(Boolean);
}

/**
 * The parts of a name that can each be a control's own words: it splits at punctuation, at a sentence end or a middot
 * or bullet, and at "and" or "to" ("Accept terms and pay", "Accept terms. Pay now"), but not at "how to" or "ways to",
 * which are help rather than a step.
 */
export const clausesOf = (name: string): string[] => splitClauses(normalizeName(name));

/** The split of clausesOf, for a text already in the reading wanted. */
export function splitClauses(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\s*[,;:()[\]|/&+\u2013\u2014\u00b7\u2022\u2023\u2219\u22c5\u25cf\u25aa]\s*|\s+-\s+|\s+(?:and|then|und|et)\s+|(?<!\b(?:how|ways?))\s+to\s+/i)
    .filter(Boolean);
}
