/** Answering a page's JavaScript dialog through the debugger (the hold that sees it open is dialog-hold.ts). */

import type { WebContents } from 'electron';
import { openDialogOf, setOpenDialog } from './dialog-state.js';

export { withDialogWatch } from './dialog-hold.js';

/** Answers the open dialog: accept (with the text a prompt takes) or dismiss. Throws when none is open. */
export async function answerDialog(target: WebContents, answer: { accept: boolean; text?: string }): Promise<string> {
  const d = openDialogOf(target);
  if (!d) throw new Error('dialog: no JavaScript dialog is open on the page');
  await target.debugger.sendCommand('Page.handleJavaScriptDialog', { accept: answer.accept, ...(answer.text !== undefined ? { promptText: answer.text } : {}) });
  setOpenDialog(target, null);
  return `${answer.accept ? 'accepted' : 'dismissed'} the ${d.type} box${answer.text !== undefined && d.type === 'prompt' ? ` with ${JSON.stringify(answer.text.slice(0, 100))}` : ''}`;
}
