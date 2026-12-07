/**
 * What the Assistant works in, wired for a live run: a window of its own on the run session (never the person's),
 * the person's logins for the sites the run is named on, and the session emptied when the window goes.
 */
import { BrowserWindow, session, type WebContents } from 'electron';
import type { RunDeps } from './act-run-types.js';
import { leaseRunSession, RUN_PARTITION, type RunSessionLease } from './run-session.js';
import { closeRunView, openRunView } from './run-view.js';

/** The windows a run can open, as `actuation-windows.ts` builds them. */
export interface RunWindows {
  openDesktopDriver(phone: WebContents, own?: { session: Electron.Session; sizeFrom: WebContents }): Promise<WebContents>;
  openActuationWindow(partition: string): BrowserWindow;
}

const SITE_DATA = ['cookies', 'localStorage', 'indexedDB', 'serviceWorkers', 'fileSystems', 'webSQL'] as const;

/**
 * The target, login, teardown and consent-cleanup parts of a live run. Every run works in a window of its own on the run
 * session and is given the person's logins for the sites it is named on. A run for a panel shows its pages in a view of
 * its own on that session, stacked over the panel's page, which the panel's own session never follows.
 */
export function runTargetDeps(windows: RunWindows, shared: WebContents | undefined): Pick<RunDeps, 'openTarget' | 'destroy' | 'clearSiteData' | 'useLogins'> {
  const destroyWindow = (target: WebContents) => {
    const win = target.isDestroyed() ? null : BrowserWindow.fromWebContents(target);
    if (win && !win.isDestroyed()) win.destroy();
  };
  const panel = shared && !shared.isDestroyed() ? shared : undefined;
  const leases = new WeakMap<WebContents, RunSessionLease>();
  return {
    openTarget: async () => {
      const lease = await leaseRunSession();
      try {
        if (!panel) {
          const webContents = windows.openActuationWindow(RUN_PARTITION).webContents;
          leases.set(webContents, lease);
          return { webContents, shared: false };
        }
        const view = await openRunView<WebContents>(panel);
        const webContents = await windows.openDesktopDriver(view, { session: lease.session, sizeFrom: panel });
        leases.set(webContents, lease);
        return { webContents, shared: false, phone: view };
      } catch (err) {
        await closeRunView();
        await lease.end();
        throw err;
      }
    },
    useLogins: async (target, url, guarded) => void (await leases.get(target)?.useLogins(url, guarded)),
    destroy: (target) => {
      destroyWindow(target);
      // The session is emptied only after the view that was using it is gone, so a late page cannot write back into it.
      void (panel ? closeRunView() : Promise.resolve()).finally(() => leases.get(target)?.end()).catch(() => undefined);
    },
    clearSiteData: (origins) => session.fromPartition(RUN_PARTITION).clearData({ origins, dataTypes: [...SITE_DATA] }),
  };
}
