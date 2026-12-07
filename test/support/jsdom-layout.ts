/** jsdom draws nothing, so the page scripts' layout reads are stood in for: every element is drawn, and its rendered text is its text content. */
import type { JSDOM } from 'jsdom';

export function standInLayout(window: JSDOM['window']): void {
  (window.Element.prototype as unknown as { checkVisibility: () => boolean }).checkVisibility = () => true;
  Object.defineProperty(window.HTMLElement.prototype, 'innerText', { configurable: true, get(this: Element) { return this.textContent; } });
}
