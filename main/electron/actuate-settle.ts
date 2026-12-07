/** actAndSettle: runs an action and waits for the navigation or DOM change it causes. */

import type { WebContents } from 'electron';
import { evalMain } from './frame-eval.js';
import { sleep } from './sleep.js';
import { PAGE_SIGNATURE_SCRIPT } from './page-signature-script.js';

/**
 * Notes whether a navigation of the page itself starts, and whether the load that follows has finished, from before the
 * action that may cause it (a listener added after the click can miss it). `finished` is set by the load events
 * themselves, not by asking `isLoading()` at one instant: a navigation can have started before the page reports loading.
 */
export function watchNavigation(target: WebContents): { started: () => boolean; finished: () => boolean; stop: () => void } {
  let started = false;
  let finished = false;
  const onStart = (event: unknown): void => {
    if ((event as { isMainFrame?: boolean } | undefined)?.isMainFrame !== false) {
      started = true;
      finished = false;
    }
  };
  const onEnd = (): void => {
    if (started) finished = true;
  };
  target.on('did-start-navigation', onStart);
  target.on('did-stop-loading', onEnd);
  target.on('did-fail-load', onEnd);
  target.on('did-navigate-in-page', onEnd);
  return {
    started: () => started,
    finished: () => finished,
    stop: () => {
      target.removeListener('did-start-navigation', onStart);
      target.removeListener('did-stop-loading', onEnd);
      target.removeListener('did-fail-load', onEnd);
      target.removeListener('did-navigate-in-page', onEnd);
    },
  };
}

/** Resolves when the watched navigation has finished (or failed), the target is gone, or after `ms`. */
export async function untilFinished(target: WebContents, watch: { finished: () => boolean }, ms: number): Promise<void> {
  const deadline = Date.now() + ms;
  while (!watch.finished() && !target.isDestroyed() && Date.now() < deadline) await sleep(40);
}

/** Resolves when the page finishes (or fails) loading, or after `ms`. */
function whenLoaded(target: WebContents, ms: number): Promise<void> {
  if (target.isDestroyed() || !target.isLoading()) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      target.removeListener('did-stop-loading', done);
      target.removeListener('did-fail-load', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    target.once('did-stop-loading', done);
    target.once('did-fail-load', done);
  });
}

/** Counts a page's DOM changes from when the script first runs, and says how long ago the last one was. Polled from the main process: a hidden window can throttle its own timers. */
const domQuietPollScript = (since: number): string => `(() => {
  if (!window.__sbMut) {
    const m = { last: ${since}, mo: null };
    m.mo = new MutationObserver(() => { m.last = Date.now(); });
    m.mo.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    window.__sbMut = m;
    return 0;
  }
  return Date.now() - window.__sbMut.last;
})()`;
const DOM_QUIET_STOP_SCRIPT = `(() => { if (window.__sbMut) { window.__sbMut.mo.disconnect(); delete window.__sbMut; } return true; })()`;
/** A page that has changed nothing for this long is taken as settled; one that never stops (a ticker, an animation) is read after DOM_SETTLE_MAX_MS regardless. */
const DOM_QUIET_MS = 250;
const DOM_SETTLE_MAX_MS = 1_500;
/** A script that answers a click a beat later (a timer, a fetch started by it) has not changed anything yet when the click returns, so an action is given at least this long. */
export const DOM_MIN_AFTER_ACTION_MS = 550;

/** Waits (bounded) for the live document to stop changing: a menu that opens, a field that is attached a moment after the click, a single-page app's next screen. */
export async function waitForDomQuiet(target: WebContents, since: number, minMs = 0, quietMs = DOM_QUIET_MS, maxMs = DOM_SETTLE_MAX_MS): Promise<void> {
  // `since` is when the action began: changes made before the observer was installed count as the last change.
  const deadline = Math.max(Date.now(), since) + maxMs;
  try {
    while (!target.isDestroyed() && Date.now() < deadline) {
      const quiet = (await evalMain(target, domQuietPollScript(since), 2_000)) as number;
      if (quiet >= quietMs && Date.now() >= since + minMs) break;
      await sleep(50);
    }
    if (!target.isDestroyed()) await evalMain(target, DOM_QUIET_STOP_SCRIPT, 2_000);
  } catch {
    // Mid-navigation or a page that will not run scripts: there is nothing to wait on.
  }
}

export async function pageSignature(target: WebContents): Promise<string> {
  try {
    return (await evalMain(target, PAGE_SIGNATURE_SCRIPT, 3_000)) as string;
  } catch {
    // The page is mid-navigation or busy: that is not "unchanged".
    return `unreadable:${Date.now()}`;
  }
}

/** How long a link click is given to show any effect before it is called ineffective. */
const LINK_EFFECT_WAIT_MS = 2_500;
const LINK_POLL_MS = 100;
export const NAV_LOAD_WAIT_MS = 8_000;

/**
 * A click or submit can trigger a navigation whose completion races the next
 * turn's buildDigest call -- observed twice in real runs (a click-then-crash
 * on gov.uk before the executeAction try/catch existed, a submit-then-
 * vanished-ref on Wikipedia even after it). Detect whether THIS action
 * actually started a navigation, and only then wait briefly for it to
 * settle -- most clicks don't navigate at all, so this must stay near-free
 * in the common case rather than taxing every action with a fixed delay.
 *
 * `linkLike` actions (a link, a form submit) are expected to move the page. A link whose handler navigates a beat
 * later, or whose page is slow to answer, is waited for (bounded); one that does nothing at all is said so plainly, so
 * the model tries something else instead of clicking the same link again.
 */
export async function actAndSettle(target: WebContents, run: () => Promise<void>, linkLike: boolean): Promise<void> {
  const watch = watchNavigation(target);
  const before = linkLike ? await pageSignature(target) : '';
  const began = Date.now();
  try {
    await run();
    // A click, a submit or an Enter can start a navigation (waited for, bounded, until the new page has loaded) or change the
    // page where it stands (waited for until the DOM stops changing). A navigation that begins while the page settles is waited for too.
    for (let round = 0; round < 3 && !target.isDestroyed(); round += 1) {
      if (watch.started() && !watch.finished()) await untilFinished(target, watch, NAV_LOAD_WAIT_MS);
      if (target.isDestroyed()) return;
      // A new page is given a quiet moment after its load (a single-page app hydrating); the same page, the time a script needs to answer the click.
      await (watch.started() ? waitForDomQuiet(target, Date.now()) : waitForDomQuiet(target, began, DOM_MIN_AFTER_ACTION_MS));
      if (!(watch.started() && !watch.finished())) break;
    }
  } finally {
    watch.stop();
  }
  if (!linkLike || target.isDestroyed()) return;
  const deadline = Date.now() + LINK_EFFECT_WAIT_MS;
  for (;;) {
    if ((await pageSignature(target)) !== before) return;
    if (target.isLoading()) {
      await whenLoaded(target, NAV_LOAD_WAIT_MS);
      await waitForDomQuiet(target, Date.now());
      return;
    }
    if (Date.now() >= deadline) break;
    await sleep(LINK_POLL_MS);
  }
  throw new Error('the click did not change the page (same URL and content) -- the link did nothing, or it opens somewhere this window cannot follow; try another way to reach it');
}
