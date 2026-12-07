import type { WebContents } from 'electron';

/** The open pages the window ticked: only a page that is itself one of `openPages`, which the caller has already checked is a web panel of the window. */
export function tickedPages(options: unknown, openPages: readonly WebContents[]): WebContents[] {
  const listed = typeof options === 'object' && options !== null ? (options as { readPages?: unknown }).readPages : undefined;
  const ids = Array.isArray(listed) ? listed.slice(0, 64) : [];
  return openPages.filter((guest) => ids.includes(guest.id));
}
