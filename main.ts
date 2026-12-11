/** The Assistant as an add-on: every IPC channel and listener it owns, registered in one place so the Browser can run without it. */
import { app } from 'electron';
import type { Addon, LentContext } from './host-types.js';
import { setPackaged } from './act/dev-env.js';
import { hostLib, lendHost } from './host-lib.js';
import { setPlaybackStore } from './main/electron/act-live-deps.js';
import { registerAiKeyHandlers } from './main/ipc/ai-key-handlers.js';
import { registerLocalAiHandlers } from './main/ipc/local-ai-handlers.js';
import { registerActRunHandlers } from './main/ipc/act-adblock-handlers.js';
import { registerAllowanceHandlers } from './main/ipc/allowance-handlers.js';
import { registerAllowanceAlphaHandlers } from './main/ipc/allowance-alpha-handlers.js';
import { registerAllowanceBuyHandlers } from './main/ipc/allowance-buy-handlers.js';
import { registerAllowanceDailyLimitHandlers } from './main/ipc/allowance-daily-limit-handlers.js';
import { registerAllowanceRewardHandlers } from './main/ipc/allowance-reward-handlers.js';
import { registerAllowanceSuccessHandlers } from './main/ipc/allowance-success-handlers.js';
import { adventureSuccessRate } from './main/electron/allowance-success.js';
import { startAssistant } from './main/electron/assistant-startup.js';
import { assistantKeys } from './main/electron/assistant-keys.js';
import { registerAssistantRemoval } from './main/electron/assistant-removal.js';
import { guardedSites } from './main/electron/guarded-sites.js';
import { registerGuardedSitesHandlers } from './main/ipc/guarded-sites-handlers.js';
import { answerPause } from './main/electron/act-step-pause.js';
import { onWallEvent } from './main/electron/actuate-walls.js';
import { RUN_PARTITION, setRunBlockerLoader } from './main/electron/run-session.js';
import { noteRunViewAttached, runViewWanted } from './main/electron/run-view.js';
import {
  allowanceConfig,
  allowanceStatus,
  joinAlphaWithCode,
  buyAllowanceCredits,
  setAllowanceDailyLimit,
  rollAllowanceReward,
  clearAllowanceSession, ensureAllowanceProfile, loadAllowanceSession,
  reportAdventureOutcome,
  sendFailureReport,
  setShareAdventureDomains,
  emailSignInCode, signInWithBrowser, signInWithEmailCode, tiamatAccountLink,
} from './main/electron/allowance-session.js';

export const assistantAddon: Addon<LentContext> = {
  id: 'assistant',
  register(ctx) {
    // First of all: a packaged app ignores the development variables (act/dev-env.ts) from its first read on.
    setPackaged(app.isPackaged);
    // Before anything that reads a lent helper.
    lendHost(ctx);
    setPlaybackStore(ctx.playbackStore);
    const { host } = ctx;
    const keys = assistantKeys(ctx);
    // First, so a person can still remove the add-on cleanly when a later step fails.
    registerAssistantRemoval(ctx, { playback: ctx.playbackStore, keys, signOut: clearAllowanceSession, guardedSites });
    loadAllowanceSession();
    setRunBlockerLoader(ctx.loadContentBlocker);
    ctx.registerWebviewPartition({ partition: RUN_PARTITION, wanted: runViewWanted, attached: noteRunViewAttached });
    // A guest profile for free adventures exists from the first launch; a slow network only delays it to the first run.
    ctx.registerStartupTask(ensureAllowanceProfile);
    ctx.registerAccountLink(tiamatAccountLink);
    startAssistant(ctx);
    registerGuardedSitesHandlers(host);
    registerAiKeyHandlers(host, { keyring: keys.keyring, apply: keys.apply });
    registerLocalAiHandlers(host, { keyring: keys.keyring, apply: keys.apply });
    registerActRunHandlers(ctx.ipcMain, {
      getMainWindow: ctx.getMainWindow,
      playbackStore: ctx.playbackStore,
      hostIpc: host,
      markPanelNavigation: (id) => ctx.gestureTracker.recordGesture(id, Date.now()),
      gestureTracker: ctx.gestureTracker,
      terms: ctx.terms,
    });
    // Host-only: a page must never be able to answer the pause before paying for the person.
    host.handle('act:pause-answer', (_e, id: unknown, answer: unknown) => answerPause(id, answer));
    registerAllowanceHandlers(host, {
      status: allowanceStatus,
      signIn: signInWithBrowser,
      emailStart: emailSignInCode,
      emailFinish: signInWithEmailCode,
      signOut: clearAllowanceSession,
      outcome: reportAdventureOutcome,
      report: sendFailureReport,
      setShareDomains: setShareAdventureDomains,
    });
    registerAllowanceAlphaHandlers(host, { joinAlpha: joinAlphaWithCode });
    registerAllowanceBuyHandlers(host, { buy: buyAllowanceCredits });
    registerAllowanceDailyLimitHandlers(host, { setDailyLimit: setAllowanceDailyLimit });
    registerAllowanceRewardHandlers(host, { rollReward: rollAllowanceReward });
    registerAllowanceSuccessHandlers(host, { successRate: () => adventureSuccessRate(allowanceConfig()?.serverUrl) });
    // Its own channel: a wall event has none of RunProgress's fields.
    onWallEvent((event) => {
      const window = ctx.getMainWindow();
      if (window) hostLib().window.sendEvent(window.webContents, 'act-wall', event);
    });
  },
};

export default assistantAddon;
