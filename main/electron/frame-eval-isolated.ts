/** Running a script in the top frame's isolated world, with the same deadline as a script in the page. */

import type { WebContents } from 'electron'; import { raceDialog } from './dialog-state.js';
import { SCRIPT_TIMEOUT_MS } from './frame-eval.js';

/** The world the digest's text step runs in: the page's script cannot reach it, so it cannot replace what the walk calls. */
export const TEXT_WORLD_ID = 1001;

type Isolated = Pick<WebContents, 'executeJavaScriptInIsolatedWorld'>;

/** The DOM is shared with the page, its globals are not. */
export async function evalIsolated(target: Isolated, script: string, timeoutMs = SCRIPT_TIMEOUT_MS): Promise<unknown> {
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`the page did not answer: its script thread is busy or stuck (timed out after ${timeoutMs / 1000}s)`)), timeoutMs);
  });
  try {
    return await Promise.race([target.executeJavaScriptInIsolatedWorld(TEXT_WORLD_ID, [{ code: script }], false), timedOut]);
  } finally {
    clearTimeout(timer);
  }
}

/** evalIsolated that gives up at once when a dialog is open. */
export function evalMainIsolated(target: Isolated, script: string, timeoutMs?: number): Promise<unknown> {
  return raceDialog(target, evalIsolated(target, script, timeoutMs));
}
