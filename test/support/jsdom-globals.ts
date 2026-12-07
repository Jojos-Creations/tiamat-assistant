/**
 * Installs a jsdom window as the global DOM, for tests that MOUNT React
 * components (createRoot + act) rather than render them to static markup.
 *
 * IMPORT THIS MODULE BEFORE ANYTHING THAT LOADS react-dom/client, MUI or
 * motion: those libraries decide once, at load time, whether they are running
 * in a browser (`typeof document`, `typeof window`). test/support/dom-harness.ts
 * imports it first for exactly that reason, and ES module evaluation follows
 * import order, so a test that imports the harness before the component under
 * test gets a real DOM underneath both.
 *
 * Every test file runs in its own process (`node --test`), so these globals
 * never leak into the static-markup tests.
 */

import { JSDOM } from 'jsdom';
import '../../tools/test-assert-guard.mjs';

export const dom = new JSDOM('<!doctype html><html><body></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true,
});

const win = dom.window as unknown as Record<string, unknown>;
const globals = globalThis as unknown as Record<string, unknown>;

Object.defineProperty(globals, 'window', { configurable: true, writable: true, value: dom.window });
Object.defineProperty(globals, 'document', { configurable: true, writable: true, value: dom.window.document });
// Node ships its own `navigator`; React and MUI sniff the user agent, so they must see jsdom's.
Object.defineProperty(globals, 'navigator', { configurable: true, value: dom.window.navigator });

// jsdom-global style: expose every window property Node's global scope does not already have
// (HTMLElement, MouseEvent, getComputedStyle, requestAnimationFrame, localStorage, ...).
// Node's own Event/EventTarget/timers/performance are kept; tests build DOM events from `window`.
const NEVER = new Set(['window', 'document', 'navigator', 'self', 'top', 'parent', 'frames', 'globalThis']);
for (const key of Object.getOwnPropertyNames(win)) {
  if (key in globals || NEVER.has(key)) continue;
  try {
    Object.defineProperty(globals, key, {
      configurable: true,
      get: () => win[key],
      set: (value: unknown) => {
        win[key] = value;
      },
    });
  } catch {
    // A property that cannot be redefined is simply not exposed.
  }
}

// phonux dispatches `new CustomEvent(...)` on DOM elements, and jsdom refuses Node's own CustomEvent.
Object.defineProperty(globals, 'CustomEvent', { configurable: true, writable: true, value: dom.window.CustomEvent });

// React 19: tell act() it is running inside a test environment.
globals.IS_REACT_ACT_ENVIRONMENT = true;

