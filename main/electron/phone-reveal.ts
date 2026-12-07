/** Pointing the person's panel at the element the Assistant is working on. */
import type { WebContents } from 'electron';
import { evalMain } from './frame-eval.js';
import { focusScript } from './focus-script.js';

const LOAD_WAIT_MS = 5_000;
const RETRY_AFTER_MS = 800;
const SCRIPT_MS = 3_000;

type Revealing = Pick<WebContents, 'isDestroyed' | 'isLoading' | 'once' | 'removeListener' | 'mainFrame'>;

/** Resolves once the panel has stopped loading (or after a bounded wait). */
function whenIdle(phone: Revealing): Promise<void> {
  if (!phone.isLoading()) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      phone.removeListener('did-stop-loading', finish);
      resolve();
    };
    const timer = setTimeout(finish, LOAD_WAIT_MS);
    phone.once('did-stop-loading', finish);
  });
}

/** Scrolls the panel to what `label` names and outlines it, in `ring` until it is taken off. A page that renders late gets one more look. */
export async function revealInPhone(phone: Revealing, label: string, ring?: string): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt++) {
    await whenIdle(phone);
    if (phone.isDestroyed()) return true;
    try {
      if ((await evalMain(phone, focusScript(label, ring), SCRIPT_MS)) === true) return true;
    } catch {
      // A page that will not answer is not known to lack the element.
      return true;
    }
    if (attempt === 0) await new Promise((r) => setTimeout(r, RETRY_AFTER_MS));
  }
  return false;
}
