import type { WebContents } from 'electron';
import { hookNavigation } from './actuation-hooks.js';

/** The hidden window runs pages nobody is watching: no pop-ups, and nothing but web pages to navigate to. */
export function confineActuationWindow(contents: Pick<WebContents, 'setWindowOpenHandler' | 'on' | 'getURL'>): void {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  hookNavigation(contents);
}
