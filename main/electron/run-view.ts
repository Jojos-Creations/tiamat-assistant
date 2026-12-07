/**
 * The second view a panel shows while its run works signed out: a `<webview>` on the run session, stacked over the
 * person's own page, which the run's driver is followed into instead of the person's session. At most one exists.
 */
import { hostLib, isWebUrl } from '../../host-lib.js';

/** The part of a WebContents this file touches, so its rules are tested without Electron. */
export interface ViewContents {
  readonly id: number;
  readonly hostWebContents?: ViewContents | null;
  isDestroyed(): boolean;
  getURL(): string;
  send(channel: string, ...args: unknown[]): void;
  once(event: 'destroyed', listener: () => void): unknown;
}

export interface RunViewEvent {
  panelWebContentsId: number;
  open: boolean;
  /** On close: the page the run ended on, for the button that opens it in the person's own page. */
  url?: string;
}

interface Held {
  panel: ViewContents;
  host: ViewContents;
  view?: ViewContents;
  attached: (view: ViewContents) => void;
  gone?: Promise<void>;
}

let held: Held | null = null;

/** True from the moment a run asks for its view until that view has attached, for the window that asked only: the only attach the guard lets onto the run partition. */
export const runViewWanted = (host: { readonly id: number }): boolean => held !== null && held.view === undefined && held.host.id === host.id;

/** The panel a run view belongs to, for the notices the panel listens for under its own id. */
export const panelOfRunView = (viewId: number): number | undefined => (held?.view?.id === viewId ? held.panel.id : undefined);

/** Asks `panel`'s window for a run view and resolves with its guest once it attaches; rejects when none does. */
export async function openRunView<V extends ViewContents>(panel: ViewContents, attachMs = 8_000): Promise<V> {
  if (held) await closeRunView();
  const host = panel.hostWebContents;
  if (!host || host.isDestroyed()) throw new Error('The Assistant could not show its own view: the panel has no window.');
  let attached!: (view: ViewContents) => void;
  const arrival = new Promise<ViewContents>((resolve) => (attached = resolve));
  const mine: Held = { panel, host, attached };
  held = mine;
  const event: RunViewEvent = { panelWebContentsId: panel.id, open: true };
  hostLib().window.sendEvent(host, 'act-run-view', event);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const view = await Promise.race([
      arrival,
      new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error('The Assistant could not show its own view: it did not attach.')), attachMs))),
    ]);
    return view as V;
  } catch (err) {
    if (held === mine) await closeRunView();
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/** A `<webview>` on the run partition attached. True when it is the view the run asked for; any other is left for the caller to refuse. */
export function noteRunViewAttached(guest: ViewContents): boolean {
  const mine = held;
  if (!mine || mine.view || guest.hostWebContents?.id !== mine.host.id) return false;
  mine.view = guest;
  mine.gone = new Promise<void>((resolve) => guest.once('destroyed', resolve));
  mine.attached(guest);
  return true;
}

/** Takes the view away: tells the panel to drop it, with the page it ended on, and waits for its guest to go (a few seconds at most). */
export async function closeRunView(goneMs = 3_000): Promise<void> {
  const mine = held;
  if (!mine) return;
  held = null;
  const shown = mine.view && !mine.view.isDestroyed() ? mine.view.getURL() : '';
  if (!mine.host.isDestroyed()) {
    const event: RunViewEvent = { panelWebContentsId: mine.panel.id, open: false, ...(isWebUrl(shown) ? { url: shown } : {}) };
    hostLib().window.sendEvent(mine.host, 'act-run-view', event);
  }
  if (mine.view && !mine.view.isDestroyed() && mine.gone) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([mine.gone, new Promise<void>((resolve) => (timer = setTimeout(resolve, goneMs)))]);
    clearTimeout(timer);
  }
}
