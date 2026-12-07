import type { WebContents } from 'electron';
import { isLoginWallCleared } from '../../act/walls.js';
import { awaitHandoff, liveDocForWallCheck } from './actuate-walls.js';
import { sameUrl } from './actuate-frames.js';
import { confirmedLoginWall } from './actuate-weak-wall.js';

/**
 * How long a page load is waited for before the run reads whatever has arrived. loadURL settles only when every
 * subresource has (a stalled ad or a long-poll can hold it for good), and the page is usually readable long before.
 */
let loadCeilingMs = 30_000;
/** Test hook: shortens (or restores) the load ceiling. */
export function setLoadCeilingMs(ms: number): void {
  loadCeilingMs = ms;
}

/** loadURL, but a load that never finishes does not hold the run: past the ceiling it goes on with what loaded. */
export async function loadWithCeiling(target: WebContents, url: string): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const ceiling = new Promise<'ceiling'>((resolve) => {
    timer = setTimeout(() => resolve('ceiling'), loadCeilingMs);
  });
  // A load still running when this one starts is aborted by it, and loadURL can reject with that load's abort (-3)
  // while this one goes on: that is not this load failing, so its end is waited for instead.
  const load = target.loadURL(url).then(
    () => 'loaded' as const,
    (err: { errno?: number; url?: string }) => {
      if (err?.errno !== -3 || !err.url || sameUrl(err.url, url)) throw err;
      return untilStopped(target);
    },
  );
  // Stopped at the ceiling, the load rejects with its abort: what loaded is kept and read, so that is not an error.
  load.catch(() => {});
  try {
    if ((await Promise.race([load, ceiling])) === 'ceiling' && !target.isDestroyed()) target.stop();
  } finally {
    clearTimeout(timer);
  }
}

/** Resolves once the page has stopped loading (at once if it already has). */
function untilStopped(target: WebContents): Promise<'loaded'> {
  return new Promise((resolve) => {
    if (target.isDestroyed() || !target.isLoading()) return resolve('loaded');
    target.once('did-stop-loading', () => resolve('loaded'));
  });
}

export async function navigate(target: WebContents, url: string, goal?: string): Promise<void> {
  await loadWithCeiling(target, url);
  // The live page, not a second fetch: a Node-side fetch would have to carry the session's cookies out of the browser.
  const wallCheck = await liveDocForWallCheck(target, url);
  const landedUrl = target.isDestroyed() ? url : target.getURL() || url;
  const detection = await confirmedLoginWall(target, url, goal, wallCheck, landedUrl);
  if (!detection) return;

  await awaitHandoff(target, detection, async (page) => {
    const { doc, html } = await liveDocForWallCheck(page, url);
    return isLoginWallCleared(html, doc);
  });
}
