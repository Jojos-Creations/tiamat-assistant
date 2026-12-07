/** What counts as an email or a long number, for the page text and the screenshots alike. Pure. */

export const EMAIL_PATTERN = '[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}\\.[A-Za-z]{2,63}'; // Capped at the mail limits: unbounded repeats take time growing with the square of a page's text.
/**
 * Eight or more digits (single space or dash between), or the common phone shapes that fewer digits-with-separators
 * rules miss: a parenthesised area code `(555) 123-4567` (optionally `+1 `), dotted `555.123.4567`, and French pairs
 * `01.23.45.67.89`. Deliberately NOT a bare digit run with dots or commas, so prices (`$1,299.99`), years, decimals and
 * versions stay readable.
 */
export const DIGITS_PATTERN =
  '\\b(?:\\d[ -]?){7,}\\d\\b' +
  '|(?:\\+\\d{1,3}[ .-]?)?\\(\\d{2,4}\\)[ .-]?\\d{3,4}[ .-]?\\d{3,4}\\b' +
  '|\\b\\d{2,4}\\.\\d{3,4}\\.\\d{4}\\b' +
  '|\\b(?:\\d{2}\\.){4}\\d{2}\\b';
