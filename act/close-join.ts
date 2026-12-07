/** Where page text meets a closing bracket the app writes after it: the two must not make an app note between them. */

import { cleanPageText } from './app-markers.js';

/** Where the last opening bracket in `t` stands, if no closing bracket follows it; brackets are compared folded. */
function lastOpen(t: string): number {
  for (let i = t.length - 1; i >= 0; i--) {
    const f = (t[i] as string).normalize('NFKC');
    if (f === '[') return i;
    if (f === ']') return -1;
  }
  return -1;
}

/**
 * Page text as it may stand right before a closing bracket the app writes: what would read as an item mark or an app
 * note once that bracket closes it ("[#7" before "]") is removed.
 */
export function beforeClose(text: string, clean: (t: string) => string = cleanPageText): string {
  let t = text;
  // Only the part after the last opening bracket can join the closing one; each pass makes `t` shorter.
  for (let at = lastOpen(t); at >= 0; at = lastOpen(t)) {
    const tail = `${t.slice(at)}]`;
    const kept = clean(tail);
    if (kept === tail) break;
    t = t.slice(0, at) + (kept.endsWith(']') ? kept.slice(0, -1) : kept);
  }
  return t;
}
