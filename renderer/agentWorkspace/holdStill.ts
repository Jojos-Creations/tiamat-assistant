/**
 * Everything that must stay where it is while a run holds the row: the row under the run's Assistant panel (holdRow), the
 * document under the cover, and the row under a finger dragged sideways in that panel.
 */
import * as React from 'react';
import { assistantOf, useHoldRow } from './holdRow.js';

/** Whether a finger that has travelled this far is dragging sideways, which is how the row is moved by touch. */
export const dragsSideways = (dx: number, dy: number): boolean => Math.abs(dx) > Math.abs(dy);

export function useHoldStill(pageId: string | undefined, held: boolean): void {
  useHoldRow(pageId, held);
  React.useEffect(() => {
    if (!held || pageId === undefined) return;
    // The cover is fixed to the window and placed for a document at its top: one scrolled even a little slides the top of the
    // pages out from under it.
    const pin = (): void => {
      if (window.scrollX !== 0 || window.scrollY !== 0) window.scrollTo(0, 0);
    };
    let from: { x: number; y: number } | null = null;
    const onStart = (event: TouchEvent): void => {
      const panel = assistantOf(pageId);
      const finger = event.touches.length === 1 ? event.touches[0] : undefined;
      from = finger && panel !== null && event.target instanceof Node && panel.contains(event.target) ? { x: finger.clientX, y: finger.clientY } : null;
    };
    const onMove = (event: TouchEvent): void => {
      const finger = event.touches[0];
      if (from === null || finger === undefined || !dragsSideways(finger.clientX - from.x, finger.clientY - from.y)) return;
      if (event.cancelable) event.preventDefault();
      event.stopPropagation();
    };
    // A row the browser scrolls itself stops taking the listener's refusal once a drag is under way, so the panel also says
    // up front that a finger on it pans up and down only.
    const panel = assistantOf(pageId);
    const before = panel instanceof HTMLElement ? panel.style.touchAction : '';
    if (panel instanceof HTMLElement) panel.style.touchAction = 'pan-y';
    pin();
    window.addEventListener('scroll', pin);
    document.addEventListener('touchstart', onStart, { capture: true, passive: true });
    document.addEventListener('touchmove', onMove, { capture: true, passive: false });
    return () => {
      if (panel instanceof HTMLElement) panel.style.touchAction = before;
      window.removeEventListener('scroll', pin);
      document.removeEventListener('touchstart', onStart, true);
      document.removeEventListener('touchmove', onMove, true);
    };
  }, [pageId, held]);
}
