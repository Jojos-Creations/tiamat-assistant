/**
 * IPC registration for the act-loop run channels: `act:start`, `act:cancel`, `act:listRuns` and the rest of `act:*`
 * that need a playback store. The page-gesture channels live in gesture-handlers.ts, which the Browser registers on
 * its own.
 */
import type { BrowserWindow, IpcMain, WebContents } from 'electron';
// A default import: outside Electron (unit tests) the package resolves to a path string with no `webContents`, and
// the tests inject `fromId`; a named import would fail to link there.
import electron from 'electron';
import type { GestureTracker } from '../../host-types.js';
import { cancelRun, handleHumanActionMessage, startRun, withholdSecretsNow } from '../electron/act-service.js';
import { humanActionAllowed } from '../electron/human-navigation.js';
import { showPrivatePage } from '../electron/act-private.js';
import type { PlaybackStore } from '../../host-types.js';
import type { HostIpc } from '../../host-types.js';
import { hostLib, isWebUrl } from '../../host-lib.js';
import { isRunMode } from '../../act/run-modes.js';
import { MAX_OPEN_PAGES } from '../../act/open-pages.js';
import { parseRecentRuns } from '../../act/recent-runs.js'; import { tickedPages } from './act-ticked-pages.js'; import { removedSitesOf } from './act-removed-sites.js';
import { panelOfRunView } from '../electron/run-view.js';
import type { TermsGuard } from '../../host-types.js';

export interface ActRunHandlersDeps {
  getMainWindow: () => BrowserWindow | null;
  playbackStore: PlaybackStore;
  /** The channels only the app window may call (`act:start`, `act:cancel`, `act:listRuns`, `act:getRunScreenshot`). */
  hostIpc: HostIpc;
  /** Looks a WebContents up by id; Electron's registry unless a test supplies one. */
  fromId?: (id: number) => WebContents | undefined;
  /** The run entry point; act-service's unless a test supplies one. */
  startRun?: typeof startRun;
  /** The gesture tracker's record of a navigation the app itself makes in a panel (the Assistant's panel following its view). */
  markPanelNavigation?: (webContentsId: number) => void;
  gestureTracker?: GestureTracker;
  /** The launch terms: no run starts before they are accepted, and passwords and cards stay hidden until the money warning was read. */
  terms: TermsGuard;
}

export function registerActRunHandlers(ipcMain: IpcMain, deps: ActRunHandlersDeps): void {
  const { getMainWindow, playbackStore, hostIpc } = deps;
  const fromId = deps.fromId ?? ((id: number) => electron.webContents.fromId(id));
  const start = deps.startRun ?? startRun;
  const toWindow = (channel: string, payload: unknown): void => {
    const window = getMainWindow();
    if (window) hostLib().window.sendEvent(window.webContents, channel, payload);
  };

  hostIpc.handle('act:start', (e, goal: unknown, url: unknown, webviewId?: unknown, options?: unknown) => {
    if (!deps.terms.accepted()) throw new Error('act:start: the terms have not been accepted on this computer');
    const askedSecrets = typeof options === 'object' && options !== null && (options as { allowSecrets?: unknown }).allowSecrets === true;
    const allowSecrets = askedSecrets && deps.terms.moneyWarned();
    const allowAdult = typeof options === 'object' && options !== null && (options as { allowAdult?: unknown }).allowAdult === true;
    const requestedMode = typeof options === 'object' && options !== null ? (options as { mode?: unknown }).mode : undefined;
    const mode = isRunMode(requestedMode) ? requestedMode : undefined;
    const rescue = typeof options === 'object' && options !== null && (options as { rescue?: unknown }).rescue === true;
    if (typeof goal !== 'string' || typeof url !== 'string' || !isWebUrl(url)) throw new Error('act:start needs a goal and a web url');
    // A webviewId names the renderer's own visible <webview> for the loop to drive instead of a private hidden
    // window. It must be a webview this window hosts: the app window itself carries the privileged bridge.
    let sharedTarget: WebContents | undefined;
    if (webviewId !== undefined) {
      const guest = typeof webviewId === 'number' ? fromId(webviewId) : undefined;
      if (!guest || guest.isDestroyed() || guest.getType() !== 'webview' || guest.hostWebContents !== e.sender) {
        throw new Error('act:start: webviewId is not a web panel of this window');
      }
      sharedTarget = guest;
    }
    // The other pages are read, never driven, but each must still be a web panel of this window.
    const listed = typeof options === 'object' && options !== null ? (options as { openPages?: unknown }).openPages : undefined;
    const openPages = (Array.isArray(listed) ? listed.slice(0, 64) : [])
      .map((id) => (typeof id === 'number' ? fromId(id) : undefined))
      .filter((guest): guest is WebContents => Boolean(guest && guest !== sharedTarget && !guest.isDestroyed() && guest.getType() === 'webview' && guest.hostWebContents === e.sender))
      .slice(0, MAX_OPEN_PAGES);
    const readPages = tickedPages(options, openPages), removedSites = removedSitesOf(options), recentRuns = parseRecentRuns(typeof options === 'object' && options !== null ? (options as { recentRuns?: unknown }).recentRuns : undefined);
    return start(
      goal,
      url,
      (progress) => toWindow('act-progress', progress),
      undefined,
      {
        sharedTarget,
        permissionDialogParent: getMainWindow(),
        onFocus: (focus) => toWindow('panel-focus', { ...focus, webContentsId: panelOfRunView(focus.webContentsId) ?? focus.webContentsId }),
        beforePhoneLoad: (phone) => deps.markPanelNavigation?.(phone.id),
      },
      { allowSecrets, allowAdult, ...(mode ? { mode } : {}), ...(rescue ? { rescue } : {}), ...(openPages.length ? { openPages } : {}), ...(readPages.length ? { readPages } : {}), ...(recentRuns.length ? { recentRuns } : {}), ...(removedSites.length ? { removedSites } : {}) },
    );
  });
  hostIpc.handle('act:cancel', () => cancelRun());
  hostIpc.handle('act:withhold-secrets', () => withholdSecretsNow());
  hostIpc.handle('act:show-private-page', (_e, url: unknown) => showPrivatePage(url));

  // handleHumanActionMessage validates both the sender and the action's shape before anything reaches a run's history.
  ipcMain.on('guest:human-action', (_e, action: unknown) => {
    if (humanActionAllowed(action, _e.sender.id, deps.gestureTracker)) handleHumanActionMessage(_e.sender.id, action);
  });

  hostIpc.handle('act:listRuns', () => playbackStore.listRuns());
  hostIpc.handle('act:getRunScreenshot', (_e, runId: unknown, turn: unknown) => {
    const buf = playbackStore.getScreenshot(runId, turn);
    return buf ? `data:image/png;base64,${buf.toString('base64')}` : null;
  });
}
