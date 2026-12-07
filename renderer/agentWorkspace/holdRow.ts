/**
 * While a run holds the row, input that starts in the run's Assistant panel must not move the row. The cover stops it everywhere
 * else, and a row that slides takes the panel, its Stop and the cover's hole out of the window while the run goes on.
 */
import * as React from 'react';

/** The body of the Assistant panel that works on page `pageId`. */
export const assistantOf = (pageId: string): Element | null => document.querySelector(`[data-assistant-panel][data-assistant-page="${CSS.escape(pageId)}"]`);

const ROW_KEYS: ReadonlySet<string> = new Set(['ArrowLeft', 'ArrowRight', 'Home', 'End']);

/** Whether the row moves on `key`: the arrows step it and Home and End run to its ends, with a modifier or without. */
export const movesRow = (key: string): boolean => ROW_KEYS.has(key);

/** Whether a wheel event would move the row: any sideways travel, or Shift, which turns the wheel sideways. */
export const wheelsSideways = (event: Pick<WheelEvent, 'deltaX' | 'shiftKey'>): boolean => event.deltaX !== 0 || event.shiftKey;

/** The nearest part of the panel's own content, from `from` up to `root`, that scrolls up and down. */
function contentScroller(from: Element | null, root: Element): HTMLElement | null {
  for (let node = from; node !== null; node = node === root ? null : node.parentElement) {
    if (node instanceof HTMLElement && /(auto|scroll)/.test(getComputedStyle(node).overflowY) && node.scrollHeight > node.clientHeight) return node;
  }
  return null;
}

/** A wheel that counts in lines moves about this many pixels a line. */
const LINE_PX = 16;

/** Keeps the row still under the Assistant panel of the run on `pageId` while `held`; the panel's own steps still scroll up and down. */
export function useHoldRow(pageId: string | undefined, held: boolean): void {
  React.useEffect(() => {
    if (!held || pageId === undefined) return;
    const panelOf = (event: Event): Element | null => {
      const panel = assistantOf(pageId);
      return panel !== null && event.target instanceof Node && panel.contains(event.target) ? panel : null;
    };
    const refuse = (event: Event): void => {
      event.preventDefault();
      event.stopPropagation();
    };
    const onKey = (event: KeyboardEvent): void => {
      if (movesRow(event.key) && panelOf(event) !== null) refuse(event);
    };
    const onWheel = (event: WheelEvent): void => {
      const panel = wheelsSideways(event) ? panelOf(event) : null;
      if (panel === null) return;
      refuse(event);
      // Refusing a diagonal swipe refuses its up-and-down part too, so that part is applied by hand.
      const scroller = event.shiftKey || event.deltaY === 0 ? null : contentScroller(event.target as Element, panel);
      if (scroller) scroller.scrollTop += event.deltaY * (event.deltaMode === 1 ? LINE_PX : 1);
    };
    // Ahead of the row's own listeners, wherever the library hangs them; a wheel listener must say it may refuse the event.
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('wheel', onWheel, { capture: true, passive: false });
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('wheel', onWheel, true);
    };
  }, [pageId, held]);
}
