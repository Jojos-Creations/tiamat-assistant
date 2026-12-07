/** The ring the pause before paying keeps on the page's own control while the person decides (addons/assistant/main/electron/focus-script.ts draws it). */
import type { WebContents } from 'electron';
import { evalMain } from './frame-eval.js';

/** The secondary orange of the app's theme, so the ring matches the glow around the page. */
export const PAUSE_RING = '#fb8b5c';

export const RELEASE_SCRIPT = '(function () { var r = window.__sbHeldRing; window.__sbHeldRing = null; if (r) r(); })()';

/** Takes the ring off: RELEASE_SCRIPT, run in `phone`. A page that has gone or will not answer has no ring to take off. */
export async function releaseInPhone(phone: Pick<WebContents, 'isDestroyed' | 'mainFrame'>): Promise<void> {
  if (!phone.isDestroyed()) await evalMain(phone, RELEASE_SCRIPT, 3_000).catch(() => {});
}
