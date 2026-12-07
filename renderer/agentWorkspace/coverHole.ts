/** What stays usable in the workspace the Assistant is using: the bands around the row, and the Assistant panel of the run. */
import * as React from 'react';
import { assistantOf } from './holdRow.js'; import { useHoldStill } from './holdStill.js'; import { bandBoxes } from './bandBoxes.js';

/**
 * Whether focus may rest on `el` while the run on `pageId` holds the workspace. The bands above and below the row (the title,
 * the links to other workspaces, the dot bar) stay usable so the person may leave, and the run's Assistant panel so they may stop it.
 */
export function staysUsable(el: Element, pageId: string | undefined): boolean {
  return el.closest('[data-column-band]') !== null || (pageId !== undefined && assistantOf(pageId)?.contains(el) === true);
}

/** A clip path over a `width` by `height` box that leaves out `hole`, given in the box's own coordinates. */
export function clipAround(width: number, height: number, hole: { left: number; top: number; right: number; bottom: number }): string {
  const l = Math.max(0, hole.left);
  const t = Math.max(0, hole.top);
  const r = Math.min(width, hole.right);
  const b = Math.min(height, hole.bottom);
  if (r <= l || b <= t) return 'none';
  return `polygon(evenodd, 0px 0px, ${width}px 0px, ${width}px ${height}px, 0px ${height}px, 0px 0px, ${l}px ${t}px, ${l}px ${b}px, ${r}px ${b}px, ${r}px ${t}px, ${l}px ${t}px)`;
}

/**
 * How far above the window's foot the cover must end: at the top of the band under the row (the dot bar and the link to the next
 * workspace), which stays usable. Null when no such band is drawn. The frames end higher, above the panels' footers.
 */
export function coverFoot(coverTop: number, windowHeight: number, bands: readonly { top: number; bottom: number }[]): number | null {
  const tops = bands.filter((band) => band.bottom > band.top && band.top > coverTop).map((band) => band.top);
  return tops.length === 0 ? null : Math.max(0, windowHeight - Math.min(...tops));
}

/** The row scrolls and panels animate without any event this can hear, so the hole is measured again on this interval. */
const MEASURE_MS = 100;

/** Keeps a hole in `cover` over the Assistant panel of the run on `pageId` while `locked`: a clipped part of an element takes no
 * clicks, so Stop can be pressed. What could move the row from inside the hole is refused (holdRow). */
export function useCoverHole(cover: React.RefObject<HTMLElement | null>, pageId: string | undefined, locked: boolean): void {
  useHoldStill(pageId, locked);
  React.useEffect(() => {
    if (!locked || pageId === undefined) return;
    const measure = (): void => {
      const el = cover.current;
      if (!el) return;
      // Down to the band, so the foot of each panel and the footers under them are covered too: their controls act on the pages.
      const foot = coverFoot(el.getBoundingClientRect().top, window.innerHeight, bandBoxes());
      const bottom = foot === null ? '' : `${foot}px`;
      if (el.style.bottom !== bottom) el.style.bottom = bottom;
      const box = el.getBoundingClientRect();
      const panel = assistantOf(pageId)?.getBoundingClientRect();
      const next = panel ? clipAround(box.width, box.height, { left: panel.left - box.left, top: panel.top - box.top, right: panel.right - box.left, bottom: panel.bottom - box.top }) : 'none';
      if (el.style.getPropertyValue('clip-path') !== next) el.style.setProperty('clip-path', next);
    };
    measure();
    const timer = setInterval(measure, MEASURE_MS);
    return () => clearInterval(timer);
  }, [cover, pageId, locked]);
}
