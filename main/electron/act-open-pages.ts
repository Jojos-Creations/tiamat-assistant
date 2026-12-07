/** Reads the other web panels of a run's workspace once, at the run's start, into the text the model gets on every turn. */

import type { WebContents } from 'electron';
import { MAX_OPEN_PAGES, openPagesText, type OpenPage } from '../../act/open-pages.js';
import { openPageView } from '../../act/open-page-view.js'; import type { RunReads } from '../../act/run-reads.js';
import type { ActionDigest } from '../../act/types.js';

/** How long one page gets to be read: a page still loading or stalled is left out rather than holding the run's start up. */
const READ_TIMEOUT_MS = 3_000;

/** The open-pages text for `pages`, read with `buildDigest`; a page that fails or is slow to read is left out. Only `ticked` pages give an address and text, count in `reads`, and are handed to `onTicked`. */
export async function readOpenPages(
  pages: readonly WebContents[] | undefined,
  buildDigest: (target: WebContents, goal?: string) => Promise<ActionDigest>,
  { goal, allowSecrets, ticked = [], reads, onTicked }: { goal: string; allowSecrets: boolean; ticked?: readonly WebContents[]; reads?: RunReads; onTicked?: (digest: ActionDigest) => void },
): Promise<string | undefined> {
  if (!pages || pages.length === 0) return undefined;
  const read = await Promise.all(
    pages.slice(0, MAX_OPEN_PAGES).map(async (page): Promise<OpenPage | null> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const late = new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), READ_TIMEOUT_MS);
        });
        const digest = await Promise.race([buildDigest(page, goal), late]);
        if (!digest) return null;
        const isTicked = ticked.includes(page); if (isTicked) reads?.note(digest.url), onTicked?.(digest);
        return openPageView(digest, isTicked, allowSecrets);
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
      }
    }),
  );
  return openPagesText(read.filter((page): page is OpenPage => page !== null));
}
