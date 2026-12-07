/**
 * The dialog action under the pause before paying. A confirm that says "Pay $500 now?" is answered yes with the dialog
 * action, never with a click, so its words are judged: the box's own text, which the digest quotes (the notes in
 * addons/assistant/main/electron/dialog-shim.ts and addons/assistant/main/electron/dialog-state.ts), and the page around it.
 */

import { takesPayment } from './pay-page.js';
import { stepKindOfBox, type StepAsk, type StepTarget } from './pay-step.js';
import { acceptsDialog } from './dialog-words.js';

/** The step a yes to the box is, or null: dismissing takes none, and a box about nothing of the four on a page that takes no payment takes none. */
export function dialogStep(action: { type: string; value?: string }, page: { url: string; title: string; box?: string; elements: readonly (StepTarget & { ref: string })[] }): StepAsk | null {
  if (action.type !== 'dialog' || !acceptsDialog(action.value)) return null;
  const words = page.box;
  const control = (words ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
  let host = '';
  try {
    host = new URL(page.url).host;
  } catch {
    // No host to name.
  }
  const boxed = stepKindOfBox(words);
  if (boxed) return { kind: boxed, control, host, by: 'dialog' };
  // A yes with no words to judge by is asked about; a bare "Are you sure?" is asked about on a page that takes payment.
  if (words === undefined) return { kind: 'send', control: '', host, by: 'unread' };
  return takesPayment(page) ? { kind: 'pay', control, host, by: 'dialog' } : null;
}
