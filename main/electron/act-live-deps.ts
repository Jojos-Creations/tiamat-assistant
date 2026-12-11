import type { BlocklistLookup, ManagedPlaybackStore } from '../../host-types.js';
import type { LiveRunTarget, RunDeps } from './act-run-types.js';
import { playbackPersist } from './playback-persist.js';
import { hostLib, hostSettings } from '../../host-lib.js';
import { overrideGuarded } from './guarded-sites.js';
import { devEnv, setPackaged } from '../../act/dev-env.js';

/** The Browser's blocklist store, handed to the add-on at startup; the live wiring reads it, tests inject `checkUrl` instead. */
let blocklist: BlocklistLookup | null = null;
export function setBlocklist(next: BlocklistLookup | null): void {
  blocklist = next;
}

/** The blocklist a run checks addresses against, or null before startup handed one over. */
export const currentBlocklist = (): BlocklistLookup | null => blocklist;

/** The Browser's recordings store, handed to the add-on at startup: the one instance, so the recordings a run saves are the ones Settings lists and clears. */
let recordings: ManagedPlaybackStore | null = null;
export function setPlaybackStore(next: ManagedPlaybackStore | null): void {
  recordings = next;
}

/** The person's consent setting (main/electron/consent-setting.ts), applied at startup and on every change. */
let acceptCookiesWhenNeeded = false;
export function setAcceptCookiesWhenNeeded(on: boolean): void {
  acceptCookiesWhenNeeded = on;
}

/** Whether a run may accept a cookie banner when the page needs it, as the person set it. */
export const acceptsCookiesWhenNeeded = (): boolean => acceptCookiesWhenNeeded;

export async function liveDeps(liveTarget: LiveRunTarget = {}): Promise<RunDeps> {
  const [actuate, claude, electronMod, screenshotRedact, look, follow, press, pause, ring, hooks, benchSwitch, runTarget, guardSwitch] = await Promise.all([
    import('./actuate.js'),
    import('../../act/claude.js'),
    import('electron'),
    import('./screenshot-redact.js'),
    import('./look.js'),
    import('./phone-follow.js'),
    import('./actuate-press.js'), import('./act-step-pause.js'), import('./pause-ring.js'), import('./actuation-hooks.js'), import('./act-bench-switch.js'), import('./run-target.js'), import('./act-bench-guard.js'),
  ]);
  // Said again here for tools/act-bench/injection, which loads the run's modules without main.ts.
  setPackaged(electronMod.app.isPackaged);
  // The bench's list, for a throwaway profile, in place of the person's own.
  const benchGuard = guardSwitch.benchGuarded(process.env, electronMod.app.isPackaged);
  if (benchGuard) overrideGuarded(benchGuard);
  const flag = (file: string) => () => hostSettings().read<boolean>(file, false, (p): p is boolean => typeof p === 'boolean');
  const appWindow = liveTarget.permissionDialogParent; // the app's window: a run without one has no one to ask
  const store = recordings;
  return {
    ...runTarget.runTargetDeps(actuate, liveTarget.sharedTarget),
    followPhone: (driver, phone, gate) => follow.followPhone(driver, phone, { beforePhoneLoad: liveTarget.beforePhoneLoad, isAppMove: (p) => hostLib().browsing.isAppNavigation(p.id) }, gate), guardNavigation: hooks.guardNavigation,
    revealInPhone: follow.revealInPhone, releaseInPhone: ring.releaseInPhone,
    emitFocus: liveTarget.onFocus,
    navigate: actuate.navigate,
    buildDigest: (target, goal) => actuate.buildDigest(target, undefined, goal), searchEngine: () => hostLib().browsing.pickSearchEngine(electronMod.session.fromPartition(hostLib().browsing.webPartition)),
    executeAction: actuate.executeAction,
    proposeAction: claude.proposeAction,
    lastCallStats: claude.getLastCallStats,
    activeModel: claude.currentActModel,
    fallbackModel: claude.fallbackModelFor,
    captureScreenshot: async (target) => {
      if (target.isDestroyed()) return undefined;
      const image = await target.capturePage();
      return image.toDataURL();
    },
    persistTurn: store ? playbackPersist(store, screenshotRedact, flag('assistant-paying.json')) : undefined,
    checkUrl: blocklist ? (u, o) => blocklist!.check(u, o) : undefined,
    adultFilterAvailable: blocklist ? () => blocklist!.adultListAvailable() : undefined,
    currentUrl: (target) => (target.isDestroyed() ? '' : target.getURL()), hasLogins: async (target, url) => !target.isDestroyed() && (await target.session.cookies.get({ url })).length > 0,
    emitWall: actuate.emitWallEvent,
    // tools/act-bench sets ACT_NO_SCREENSHOT_RETRY: its runs are unattended, and the prompt would open on the owner's screen.
    // With --screenshots it sets ACT_BENCH_ALLOW_SCREENSHOTS instead, to measure the retry without the prompt; its
    // throwaway profile and simulated model mean the screenshot never leaves the machine. A packaged app reads neither,
    // so it always asks before a screenshot goes to the model.
    checkScreenshotPermission: devEnv('ACT_BENCH_ALLOW_SCREENSHOTS', process.env, electronMod.app.isPackaged)
      ? () => Promise.resolve(true)
      : devEnv('ACT_NO_SCREENSHOT_RETRY', process.env, electronMod.app.isPackaged)
        ? undefined
        : () => screenshotRedact.checkScreenshotPermission(liveTarget.permissionDialogParent ?? null),
    // The stuck retry gets the whole viewport (still redacted): what the digest missed can be anywhere on screen.
    look: look.captureLook,
    captureAnnotatedScreenshot: (target, digest, extra) =>
      screenshotRedact.captureAnnotatedScreenshot(target, digest, screenshotRedact.FULL_VIEWPORT_FRACTION, extra),
    proposeActionWithScreenshot: (goal, digest, history, screenshot, opts) =>
      claude.proposeAction(goal, digest, history, { ...opts, screenshot }),
    consentContext: actuate.consentContextOf,
    consentPress: { read: async (t, r) => (await import('./consent-reads.js')).consentReadOf(t, r), traces: async (t) => (await import('./consent-traces-read.js')).consentTracesOf(t) },
    pressContext: press.pressContextOf,
    askPerson: appWindow ? pause.windowAsker((event) => !appWindow.isDestroyed() && hostLib().window.sendEvent(appWindow.webContents, 'act-pause', event)) : benchSwitch.benchAsker(process.env, electronMod.app.isPackaged), siteGranularity: benchSwitch.benchGranularity(process.env, electronMod.app.isPackaged),
    // Off unless assistant-paying.json in userData says true: during the alpha the Assistant hands every pay step back.
    payingAllowed: flag('assistant-paying.json'),
    acceptCookiesWhenNeeded: acceptsCookiesWhenNeeded,
  };
}
