/**
 * Wall events and the hand-off wait. awaitHandoff promotes a private actuation window while the person clears a wall;
 * a shared `<webview>` has no top-level window (BrowserWindow.fromWebContents is null), so there it only polls.
 */

import { BrowserWindow, type WebContents } from 'electron';
import type { SimpleDocument } from '../../host-types.js';
import { hostLib } from '../../host-lib.js';
import { CHALLENGE_MARKER_SCRIPT, interpretChallengeMarker } from '../../act/challenge-marker.js';
import type { WallDetection, WallKind } from '../../act/walls.js';
import { evalMain, SCRIPT_TIMEOUT_MS } from './frame-eval.js';
import { driverPhones } from './actuation-windows.js';
import { sleep } from './sleep.js';

/** One acting run at a time (act-service.ts's own `currentRun` is the same shape) — a single listener slot rather than a full event bus. */
export type WallEvent =
  | { type: 'wall-detected'; kind: WallKind; reason: string; url: string }
  | { type: 'wall-resumed'; kind: WallKind; url: string }
  | { type: 'wall-timeout'; kind: WallKind; url: string };

let wallListener: ((event: WallEvent) => void) | null = null;

/** Subscribe to wall lifecycle events. Returns an unsubscribe function. */
export function onWallEvent(listener: (event: WallEvent) => void): () => void {
  wallListener = listener;
  return () => {
    if (wallListener === listener) wallListener = null;
  };
}

export function emitWallEvent(event: WallEvent): void {
  wallListener?.(event);
}

const HANDOFF_POLL_MS = 1_000;
/** How often a driver is reloaded to see whether the panel cleared its wall. */
const DRIVER_RELOAD_GAP_MS = 5_000;

/**
 * How long a login or a CAPTCHA handed to the person is waited on. The person is shown the window when the wait
 * starts; ten minutes is ample for a sign-in or a code from a phone, and a hand-off nobody took ends the run rather
 * than holding it.
 */
const HANDOFF_MAX_WAIT_MS = 10 * 60 * 1000;


/**
 * Poll `isCleared` until it reports the wall is gone, the target is
 * destroyed, or HANDOFF_MAX_WAIT_MS elapses. Used by both navigate() (Layer
 * A) and buildDigest() (Layer B) below.
 *
 * Promotes a real, private actuation `BrowserWindow` to visible while
 * waiting -- but only when `BrowserWindow.fromWebContents(target)` actually
 * finds one. The shared, visible `<webview>`'s own `WebContents` is a guest
 * view, not a top-level window, so that lookup comes back null there (a
 * documented Electron gap, not a bug in this file) -- there is nothing to
 * promote because the page is ALREADY visible in the user's own result
 * panel, so this just polls without ever calling setSize/show/focus/hide.
 */
export async function awaitHandoff(
  target: WebContents,
  detection: WallDetection,
  isCleared: (page: WebContents) => Promise<boolean>,
  maxWaitMs: number = HANDOFF_MAX_WAIT_MS,
): Promise<'cleared' | 'timeout' | 'destroyed'> {
  emitWallEvent({
    type: 'wall-detected',
    kind: detection.kind,
    reason: detection.reason,
    url: target.isDestroyed() ? '' : target.getURL(),
  });
  // A driver is never shown: the panel it works for follows it to the wall and the person clears it there.
  const phone = driverPhones.get(target);
  const promotable = target.isDestroyed() || phone ? null : BrowserWindow.fromWebContents(target);
  if (promotable) {
    promotable.setSize(1280, 900);
    promotable.show();
    promotable.focus();
  }

  const deadline = Date.now() + maxWaitMs;
  let lastReloadAt = 0;
  while (Date.now() < deadline) {
    if (target.isDestroyed()) return 'destroyed';
    await sleep(HANDOFF_POLL_MS);
    if (target.isDestroyed()) return 'destroyed';

    let cleared = false;
    try {
      if (phone && !phone.isDestroyed()) {
        // The wall clears in the panel; the driver then reloads to carry the shared cookies, and must clear too.
        if (Date.now() - lastReloadAt > DRIVER_RELOAD_GAP_MS && (await isCleared(phone))) {
          lastReloadAt = Date.now();
          await target.loadURL(target.getURL()).catch(() => {});
          cleared = await isCleared(target);
        }
      } else {
        cleared = await isCleared(target);
      }
    } catch {
      // The live page can be mid-navigation exactly when a poll tick fires
      // (the user just submitted the login form) — treat that race as "not
      // cleared yet" and try again next tick, never as a crash.
      cleared = false;
    }
    if (cleared) {
      const url = target.isDestroyed() ? '' : target.getURL();
      if (promotable && !promotable.isDestroyed()) promotable.hide();
      emitWallEvent({ type: 'wall-resumed', kind: detection.kind, url });
      return 'cleared';
    }
  }

  const url = target.isDestroyed() ? '' : target.getURL();
  if (promotable && !promotable.isDestroyed()) promotable.hide();
  emitWallEvent({ type: 'wall-timeout', kind: detection.kind, url });
  return 'timeout';
}


/** Re-reads the live page's current HTML for a Layer A resume check. */
export async function liveDocForWallCheck(target: WebContents, requestedUrl = ''): Promise<{ doc: SimpleDocument; html: string }> {
  const html = (await evalMain(target, 'document.documentElement.outerHTML')) as string;
  // A fresh window whose first document never arrived has no URL yet: the one asked for stands in.
  return { doc: await hostLib().reader.parseHtml(html, target.getURL() || requestedUrl), html };
}

/** How long a challenge is given to pass on its own before it is handed to the person, and how often it is looked at. */
let challengeSettleMs = 5_000;
const CHALLENGE_SETTLE_POLL_MS = 500;

/** Test hook: shortens (or restores) the wait for a challenge to pass on its own. */
export function setChallengeSettleMs(ms: number): void {
  challengeSettleMs = ms;
}

/** Layer B, checked every turn: a known CAPTCHA/challenge vendor fingerprint on the live page. On a hit, promotes the window (if there is one to promote -- see awaitHandoff) and polls the same marker script until it stops matching before returning the (now post-clearance) digest. */
export async function checkChallengeWall(target: WebContents, timeoutMs = SCRIPT_TIMEOUT_MS): Promise<void> {
  const markerJson = (await evalMain(target, CHALLENGE_MARKER_SCRIPT, timeoutMs)) as string;
  let detection = interpretChallengeMarker(markerJson);
  if (!detection) return;
  // Many checks pass on their own in a second or two ("Checking your browser..." then the page): wordpress.com and
  // sagepub.com showed one to the crawl and cleared before a person could have looked. Only a check still there after
  // CHALLENGE_SETTLE_MS is handed to the person. Nothing here acts on the check; the page clears it or it does not.
  const settleUntil = Date.now() + challengeSettleMs;
  while (detection && Date.now() < settleUntil && !target.isDestroyed()) {
    await sleep(CHALLENGE_SETTLE_POLL_MS);
    if (target.isDestroyed()) return;
    try {
      detection = interpretChallengeMarker((await evalMain(target, CHALLENGE_MARKER_SCRIPT, timeoutMs)) as string);
    } catch {
      // mid-navigation as the check passes: read again on the next poll
    }
  }
  if (!detection) return;

  await awaitHandoff(target, detection, async (page) => {
    const stillJson = (await evalMain(page, CHALLENGE_MARKER_SCRIPT)) as string;
    return interpretChallengeMarker(stillJson) === null;
  });
}
