/** Keeps the pause card's answers where a press can reach them: inside the Assistant's list, the window, and clear of what lies over the list. */
import * as React from 'react';

/** How often, and for how long at most, the answers are brought again while the list is still moving, in ms. */
const SETTLE_EVERY_MS = 150;
const SETTLE_AT_LEAST_MS = 1500;
const SETTLE_FOR_MS = 5000;

/** The Assistant panel's list of runs, which scrolls up and down and holds the card. */
const scrollerOf = (el: HTMLElement): HTMLElement | null => el.closest<HTMLElement>('[data-assistant-list]');

/** What can lie over the list: the panel's header and footer, drawn inside its frame, and the run's banner. */
const OVER_LIST = '[data-panel-chrome-part], [data-assistant-footer], [data-agent-workspace-banner]';

/**
 * Scrolls the list that holds `answers` until they are inside the list and the window and clear of what can lie over
 * the list. Only that list is moved: scrolling anything around it would slide the row the run holds still.
 */
export function bringIntoView(answers: HTMLElement): void {
  const list = scrollerOf(answers);
  if (!list) return;
  const room = list.getBoundingClientRect();
  let top = Math.max(room.top, 0);
  let bottom = Math.min(room.bottom, window.innerHeight);
  const middle = (room.top + room.bottom) / 2;
  for (const over of document.querySelectorAll(OVER_LIST)) {
    if (list.contains(over)) continue;
    const r = over.getBoundingClientRect();
    if (r.height === 0 || r.right <= room.left || r.left >= room.right || r.bottom <= top || r.top >= bottom) continue;
    if ((r.top + r.bottom) / 2 > middle) bottom = Math.min(bottom, r.top);
    else top = Math.max(top, r.bottom);
  }
  const box = answers.getBoundingClientRect();
  const margin = 12;
  if (box.bottom + margin > bottom) list.scrollTop += Math.min(box.bottom + margin - bottom, box.top - margin - top);
  else if (box.top - margin < top) list.scrollTop -= top - (box.top - margin);
}

/** Brings `answers` into view when the card appears and again whenever the window or the list changes size while it waits. */
export function useAnswersInView(answers: React.RefObject<HTMLElement | null>): void {
  // The ask changes nothing the list scrolls on, and a resize moves the list only once the row has been laid out
  // again, which can take a while in a window drawn in the background, so the answers are brought again as it settles.
  React.useEffect(() => {
    const el = answers.current;
    if (!el) return;
    let timer: ReturnType<typeof setInterval> | undefined;
    // Until the list and the answers have held still for three looks in a row, and for no less than a moment.
    const settle = (): void => {
      clearInterval(timer);
      const started = Date.now();
      let last = '';
      let still = 0;
      const look = (): void => {
        bringIntoView(el);
        const r = scrollerOf(el)?.getBoundingClientRect();
        const a = el.getBoundingClientRect();
        const now = `${r?.top} ${r?.bottom} ${r?.left} ${a.top} ${a.left}`;
        still = now === last ? still + 1 : 0;
        last = now;
        const took = Date.now() - started;
        if ((still >= 3 && took > SETTLE_AT_LEAST_MS) || took > SETTLE_FOR_MS) clearInterval(timer);
      };
      look();
      timer = setInterval(look, SETTLE_EVERY_MS);
    };
    settle();
    const list = scrollerOf(el);
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(settle);
    if (list) watch?.observe(list);
    window.addEventListener('resize', settle);
    return () => {
      clearInterval(timer);
      watch?.disconnect();
      window.removeEventListener('resize', settle);
    };
  }, []);
}
