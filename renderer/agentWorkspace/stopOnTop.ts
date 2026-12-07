/** Whether the run's own Stop can be pressed, and the lift that keeps the banner's Cancel above a page that fills the window. */
import * as React from 'react';
import { flushSync } from 'react-dom';
import { toggleMaximize, useMaximizedPanel } from 'phonux';
import { VIEW_PENDING } from 'tiamat-renderer-host';

const LOOK_MS = 100; // How often the Stop button is looked for: the row scrolls and panels animate without any event this can hear.

/** Whether the middle of `stop` is inside the window, which is where a person can press it. */
export function inReach(stop: { left: number; top: number; right: number; bottom: number }, width: number, height: number): boolean {
  const [x, y] = [(stop.left + stop.right) / 2, (stop.top + stop.bottom) / 2];
  return stop.right > stop.left && stop.bottom > stop.top && x >= 0 && x <= width && y >= 0 && y <= height;
}

/**
 * Whether a press on the middle of `stop` would land on it: nothing lies over it, a page that fills the window included, and no
 * page's own view is still the size it was before its element moved (VIEW_PENDING), as the browser sends a press by that view.
 */
export function takesPress(stop: Element): boolean {
  const box = stop.getBoundingClientRect();
  if (!inReach(box, window.innerWidth, window.innerHeight) || typeof document.elementFromPoint !== 'function') return false;
  return document.querySelector(`webview[${VIEW_PENDING}]`) === null && stop.contains(document.elementFromPoint((box.left + box.right) / 2, (box.top + box.bottom) / 2));
}

/** Whether the Stop button of the run on `pageId` can be pressed now: its Assistant panel is open, in view and under nothing. */
export function useStopInReach(pageId: string | undefined, watching: boolean): boolean {
  const [reach, setReach] = React.useState(false);
  React.useEffect(() => {
    if (!watching || pageId === undefined) return setReach(false);
    let seen: Element | null = null;
    const look = (): void => {
      seen = document.querySelector(`[data-assistant-panel][data-assistant-page="${CSS.escape(pageId)}"] [data-assistant-stop]`);
      setReach(seen !== null && takesPress(seen));
    };
    look();
    const timer = setInterval(look, LOOK_MS);
    // A Stop taken out of the page is gone before the next look, so that is heard at once and drawn before the next frame.
    const gone = new MutationObserver(() => {
      if (seen !== null && !seen.isConnected) flushSync(look);
    });
    gone.observe(document.body, { childList: true, subtree: true });
    return () => {
      clearInterval(timer);
      gone.disconnect();
    };
  }, [pageId, watching]);
  // A panel that fills the window is over the cover, and a press aimed at the banner drawn over it can still land in it, so it goes back to its slot.
  const { maximized } = useMaximizedPanel();
  React.useEffect(() => void (watching && maximized && !reach && toggleMaximize()), [watching, maximized, reach]);
  return reach;
}

/**
 * Keeps `banner` above a page that fills the window. Such a page is in the browser's top layer, over every z-index, so the banner
 * joins that layer after it; whatever is shown there last is on top. Elsewhere the banner keeps its place under the app's dialogs.
 */
export function useAboveFullscreen(banner: React.RefObject<HTMLElement | null>): void {
  const { maximized } = useMaximizedPanel();
  React.useEffect(() => {
    const el = banner.current;
    if (!maximized || !el || typeof el.showPopover !== 'function') return;
    el.setAttribute('popover', 'manual');
    try {
      el.showPopover();
    } catch {
      // Unshown, an element with the attribute is not drawn at all, and the banner must be.
      el.removeAttribute('popover');
    }
    return () => {
      if (el.matches(':popover-open')) el.hidePopover();
      el.removeAttribute('popover');
    };
  }, [banner, maximized]);
}
