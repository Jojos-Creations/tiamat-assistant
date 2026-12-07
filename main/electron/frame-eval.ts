/**
 * Running a script in a page, with a deadline.
 *
 * Every script the acting loop injects goes through the page's top frame, not `WebContents.executeJavaScript`:
 * that one does not resolve while the page is still "loading", and a page full of ad and tracker frames (IMDb
 * has 145) may never stop loading, which hung the whole loop with no error. The frame's own call answers as soon
 * as the page's script thread does. This module has no runtime import of electron, so the screenshot code can
 * share it without pulling the app in under plain node.
 */

import type { WebContents, WebFrameMain } from 'electron'; import { raceDialog } from './dialog-state.js';

/** How long one script may take before the loop gives up on the page with a clear error instead of waiting for ever. */
export const SCRIPT_TIMEOUT_MS = 20_000;

/** Runs a script in a frame, failing with a plain error if the page does not answer in time. */
export async function evalIn(
  frame: Pick<WebFrameMain, 'executeJavaScript'>,
  script: string,
  timeoutMs = SCRIPT_TIMEOUT_MS,
): Promise<unknown> {
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`the page did not answer: its script thread is busy or stuck (timed out after ${timeoutMs / 1000}s)`)),
      timeoutMs,
    );
  });
  try {
    return await Promise.race([frame.executeJavaScript(script, false), timedOut]);
  } finally {
    clearTimeout(timer);
  }
}

/** A script in the page's top frame. */
export function evalMain(target: Pick<WebContents, 'mainFrame'>, script: string, timeoutMs?: number): Promise<unknown> {
  return raceDialog(target, evalIn(target.mainFrame, script, timeoutMs));
}
