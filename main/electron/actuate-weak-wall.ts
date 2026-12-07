/** A thin page with sign-in words is the weakest login signal: a single-page app's shell reads the same. Wait for it to fill in before believing it. */

import type { WebContents } from 'electron';
import { detectLoginWall, type WallDetection } from '../../act/walls.js';
import type { SimpleDocument } from '../../host-types.js';
import { loginWaived } from './actuate-waiver.js';
import { liveDocForWallCheck } from './actuate-walls.js';
import { sleep } from './sleep.js';

let settleMs = 3_000;
const POLL_MS = 500;

/** Test hook: shortens (or restores) how long a weak login wall waits for its page to fill in. */
export function setWeakWallSettleMs(ms: number): void {
  settleMs = ms;
}

/** `detection` when it is not the thin-page rule, or when the page is still thin after a bounded wait; null once the page fills in with real content. */
export async function settledLoginWall(target: WebContents, url: string, detection: WallDetection): Promise<WallDetection | null> {
  if (detection.signal !== 'thin') return detection;
  const until = Date.now() + settleMs;
  let current: WallDetection | null = detection;
  while (current?.signal === 'thin' && Date.now() < until && !target.isDestroyed()) {
    await sleep(POLL_MS);
    if (target.isDestroyed()) return null;
    try {
      const { doc, html } = await liveDocForWallCheck(target, url);
      current = detectLoginWall({ doc, html, landedUrl: target.getURL() || url });
    } catch {
      // mid-navigation: read again on the next poll
    }
  }
  return current;
}

/** The login wall to hand to the person at the start of a run, or null: no wall, a thin page that filled in, or a sign-in the goal supplies the login for. */
export async function confirmedLoginWall(
  target: WebContents,
  url: string,
  goal: string | undefined,
  page: { doc: SimpleDocument; html: string },
  landedUrl: string,
): Promise<WallDetection | null> {
  const first = detectLoginWall({ doc: page.doc, html: page.html, landedUrl });
  if (!first) return null;
  const detection = await settledLoginWall(target, url, first);
  return detection && !(await loginWaived(target, url, goal, detection, first.signal, page.html, landedUrl)) ? detection : null;
}
