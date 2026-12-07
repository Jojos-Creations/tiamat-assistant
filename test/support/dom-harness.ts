/**
 * Mounts the add-on's window code in jsdom with React `act` and a recording stand-in for the `window.phonuxApp` bridge
 * the Browser's window hands it, so a test can click a component and read back what it asked the host for.
 *
 * Import it BEFORE any component: jsdom-globals must run before MUI and react-dom/client are loaded, which decide once
 * whether they are in a browser. A harness that mounted nothing would make every assertion about absence pass, so a
 * test that checks absence also checks that its positive case is on the page.
 */

import { dom } from './jsdom-globals.js';
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { mock } from 'node:test';
import { prefs } from 'tiamat-renderer-host';

const win = dom.window as unknown as Record<string, unknown> & Window;

/** One call the window code made to the bridge. */
export interface BridgeCall {
  name: string;
  /** The call's arguments, minus function arguments (callbacks are not comparable). */
  args: unknown[];
}

/** Every bridge call made, in order. Cleared by `cleanup`. */
export const bridgeLog: BridgeCall[] = [];

const record = (name: string, args: unknown[]): void => {
  bridgeLog.push({ name, args: args.filter((a) => typeof a !== 'function') });
};

/** Installs an empty `window.phonuxApp`; a test adds the members its component calls. */
export function installFakeBridge(): void {
  (win as unknown as { phonuxApp?: unknown }).phonuxApp = { capabilities: { windowBar: true, appleKeys: false } };
}

/** Removes `window.phonuxApp`, as when the preload did not run. */
export function removeBridge(): void {
  delete win.phonuxApp;
}

/** The log as `name(arg,arg)` strings (JSON-encoded args), for exact-order assertions. */
export function callSummary(): string[] {
  return bridgeLog.map(({ name, args }) => (args.length === 0 ? name : `${name}(${args.map((a) => JSON.stringify(a)).join(',')})`));
}

/** Every logged call to `name`, in order. */
export function callsTo(name: string): BridgeCall[] {
  return bridgeLog.filter((c) => c.name === name);
}

/** Records `name` with its arguments, then resolves with `value`: a bridge member a test only needs to see called. */
export const recording =
  <T>(name: string, value?: T) =>
  (...args: unknown[]): Promise<T | undefined> => {
    record(name, args);
    return Promise.resolve(value);
  };

// jsdom has no CSS.escape.
const globals = globalThis as unknown as Record<string, unknown>;
if (globals.CSS === undefined) globals.CSS = { escape: (value: string) => value.replace(/["\\]/g, '\\$&') };

const mounted: Array<{ root: Root; container: HTMLElement }> = [];

/** Renders `element` into a fresh container inside act, so mount effects and their resolved promises have run. */
export async function mount(element: ReactElement): Promise<HTMLElement> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted.push({ root, container });
  await act(async () => {
    root.render(element);
  });
  return container;
}

/** Dispatches a bubbling, cancelable click inside act. */
export async function click(el: Element): Promise<void> {
  await act(async () => {
    el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
  });
}

/** Sets an input's or select's value the way a person does, then dispatches the bubbling event React listens to, inside act. */
export async function change(el: HTMLInputElement | HTMLSelectElement, value: string): Promise<void> {
  const isSelect = el instanceof dom.window.HTMLSelectElement;
  const proto = isSelect ? dom.window.HTMLSelectElement.prototype : dom.window.HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
    el.dispatchEvent(new dom.window.Event(isSelect ? 'change' : 'input', { bubbles: true }));
  });
}

/** Waits `ms` of real time without touching setTimeout, so it works while fake timers are on. */
export async function realWait(ms: number): Promise<void> {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    await act(async () => {
      await new Promise((resolve) => setImmediate(resolve));
    });
  }
}

/** Lets already-resolved promises run (state set from `.then`), without advancing any timer. */
export async function settle(): Promise<void> {
  await act(async () => {});
}

/** Waits `ms` of real time inside act. Not for use with fake timers on. */
export async function sleep(ms: number): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

/** Freezes setTimeout and Date until `advance`; undone by `cleanup`. Call BEFORE mounting so mount-time timers are frozen too. */
export function useFakeTimers(): void {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_750_000_000_000 });
}

/** Advances frozen time by `ms` inside act, so the state changes the timers make are flushed. */
export async function advance(ms: number): Promise<void> {
  await act(async () => {
    mock.timers.tick(ms);
  });
}

/** Records console.error calls (and swallows them) until `cleanup`. */
export function captureConsoleErrors(): unknown[][] {
  const seen: unknown[][] = [];
  mock.method(console, 'error', (...args: unknown[]) => {
    // Node prints this once per process, on the first mock.timers.enable, and it says nothing about the code under test.
    if (typeof args[0] === 'string' && args[0].includes('ExperimentalWarning: The MockTimers API')) return;
    seen.push(args);
  });
  return seen;
}

/** Unmounts everything and puts the stores, timers and bridge back to their start state. Call from afterEach. */
export async function cleanup(): Promise<void> {
  for (const { root, container } of mounted.splice(0)) {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  }
  mock.timers.reset();
  mock.restoreAll();
  document.body.innerHTML = '';
  removeBridge();
  bridgeLog.length = 0;
  try {
    dom.window.localStorage.clear();
  } catch {
    // A test that replaced localStorage restores it itself.
  }
  prefs.forget();
}
