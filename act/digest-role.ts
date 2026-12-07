/** A control's role as the model sees it, from the page's role attribute or the element's tag. */

/** A role as one word: the page's role attribute may hold several (the first is meant) or any text at all. */
export function roleWord(raw: string): string {
  const word = raw.trim().split(/\s+/)[0] ?? '';
  return /^(?:[a-z][a-z0-9-]*)?$/i.test(word) ? word : 'clickable';
}
