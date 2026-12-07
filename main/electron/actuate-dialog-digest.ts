/** buildDigest with the dialog check: a page with a JavaScript dialog open cannot be read (it is blocked), so the digest says what the dialog is. */

import type { WebContents } from 'electron';
import type { ActionDigest } from '../../act/types.js';
import { DialogOpenError, dialogNote, openDialogOf, type OpenDialog } from './dialog-state.js'; import { withDialogWatch } from './dialog-watch.js'; import { withPdfText } from './pdf-digest.js'; import { withDialogNote } from './dialog-shim.js';
import { buildDigest as readPage } from './actuate-digest.js';

function dialogDigest(target: WebContents, d: OpenDialog): ActionDigest {
  return { url: target.getURL(), title: target.getTitle(), excerpt: dialogNote(d), elements: [], box: d.message };
}

export function buildDigest(target: WebContents, timeoutMs?: number, goal?: string): Promise<ActionDigest> {
  return withDialogWatch(target, async () => {
    const open = openDialogOf(target);
    if (open) return dialogDigest(target, open);
    try {
      return await withDialogNote(target, await withPdfText(target, await readPage(target, timeoutMs, goal), goal));
    } catch (err) {
      if (err instanceof DialogOpenError) return dialogDigest(target, err.dialog);
      throw err;
    }
  });
}
