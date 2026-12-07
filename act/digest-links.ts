/** Every link on a read page, kept in the main process for the address check and never sent to the model. */

import { MAX_URL } from './digest-element.js';

/** Links the address check keeps from one page; the element list lists at most 200, a page may hold far more. */
export const MAX_PAGE_LINKS = 2000;

export interface DigestLinks {
  /** The absolute http(s) address of every link on the page, as the browser resolved it. Removed before the model. */
  links?: string[];
}

/** The page's link list as the digest script returned it, which the page controls: web addresses only, capped. */
export function clampLinks(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out = new Set<string>();
  for (const item of raw) {
    if (out.size >= MAX_PAGE_LINKS) break;
    if (typeof item === 'string' && item.length <= MAX_URL && /^https?:\/\//i.test(item)) out.add(item);
  }
  return [...out];
}
