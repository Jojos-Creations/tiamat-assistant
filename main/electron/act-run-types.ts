import type { BrowserWindow, WebContents } from 'electron';
import type { ActionDigest, AgentAction } from '../../act/types.js';
import type { RecentRun } from '../../act/recent-runs.js';
import type { ClaudeCallStats, ProposeActionOptions } from '../../act/claude.js';
import type { RunMode } from '../../act/run-modes.js'; import type { SearchEngine } from '../../host-types.js';
import type { BlockHit } from '../../host-types.js';
import type { WallEvent } from './actuate-walls.js';
import type { LookResult } from './look.js';
import type { PrivateMark, PrivatePattern } from '../../act/private-page.js';
import type { ConsentContext } from '../../act/consent.js';
import type { ConsentPressReaders } from './consent-target.js';
import type { SiteProgress, StepPauseDeps } from './act-step-pause.js';
import type { FollowGate } from './follow-gate.js';

export type RunResult = 'done' | 'stuck' | 'stopped';

/**
 * Distinguishes the four ways a run can end without the model saying
 * "done" -- 'model' (the model itself proposed the "stuck" action -- it was
 * still able to respond and chose to give up), 'cap' (the hard step cap,
 * MAX_TURNS, was exhausted while it was still trying), 'timeout' (the
 * overall deadline, OVERALL_TIMEOUT_MS, elapsed while it was still trying),
 * and 'error' (a permanent, non-retryable API error -- see
 * NON_RETRYABLE_STATUSES -- ended the run after a single attempt, bypassing
 * finishStuck's screenshot-assisted retry entirely: a screenshot cannot fix
 * an account-level API problem). All collapse to the RunResult 'stuck' that
 * client/src/bridge.ts's RunResult mirror and the act:start caller expect;
 * the finer reason rides on the per-turn RunProgress stream (stuckReason
 * below), so a reader of that stream can tell a user *why*, not just *that*.
 */
export type StuckReason = 'model' | 'cap' | 'timeout' | 'error' | 'blocked' | 'budget';

export interface RunProgress extends SiteProgress {
  /** Stable across every turn of one run -- lets a caller correlate progress events with that run's persisted playback screenshots (see playback-store.ts). */
  runId: string;
  turn: number;
  action?: AgentAction;
  digestSummary: { url: string; title: string; elementCount: number; private?: PrivateMark };
  rejected?: boolean;
  reason?: string;
  error?: string;
  /** A note that is not a failure, e.g. that adult-site filtering could not run this time. */
  notice?: string;
  /**
   * Set only on the progress event that reports a run ending without the
   * model saying "done" -- see StuckReason above. Absent on every other
   * event, including a 'done' finish and every ordinary in-progress turn.
   */
  stuckReason?: StuckReason;
  /** On a model-stuck event whose page is a bot check or a sign-in wall: which (addons/assistant/act/stuck-wall.ts). A label only. */
  wallKind?: 'login' | 'challenge';
  stats?: ClaudeCallStats | null;
  /** The model that answered this turn; differs from the configured one when a stuck turn was retried on the fallback. */
  model?: string;
  /** Best-effort data URL of the actuation window at this turn -- the only visible trace of a run that otherwise happens in a hidden window. Absent if capture failed or no capture dep was supplied (e.g. under test). */
  screenshot?: string;
  /** The sites whose pages the model had read when this event happened, by name only; the run's last event holds the whole set. */
  readSites?: string[];
}

/** Result of the one bounded screenshot-assisted fallback attempt, or null if it never ran or produced nothing usable. */
export interface ScreenshotCapture {
  base64: string;
  labels: { label: number; ref: string }[];
}

/**
 * What one run acts on, and who owns tearing it down: a private window the run opened for itself (`shared: false`), or
 * the person's own visible `<webview>` (`shared: true`). startRun's `finally` decides whether `destroy` is called at
 * all, so "never tear down the shared target" is a property of the loop that a fake `destroy` proves in a unit test.
 */
export interface ActuationTarget {
  webContents: WebContents;
  shared: boolean;
  /**
   * The person's visible panel, when `webContents` is a hidden desktop-width driver working on its behalf: the panel
   * follows the driver's pages and points at what the Assistant is working on. The driver is the run's own (destroyed
   * at its end, so `shared` is false); the panel never is.
   */
  phone?: WebContents;
}

/** Tells a web panel what the Assistant is working on that its layout does not show; `label: null` clears the notice. */
export interface PhoneFocusEvent {
  webContentsId: number;
  label: string | null;
}

/** Everything the loop needs that touches the real page or the real model — injectable for tests. */
export interface RunDeps extends StepPauseDeps {
  openTarget: () => ActuationTarget | Promise<ActuationTarget>;
  /** Makes `phone` load the pages `driver` navigates to, and the driver the pages a person opens in `phone`. Returns the stop function. */
  followPhone?: (driver: WebContents, phone: WebContents, gate?: FollowGate) => () => void;
  /** Scrolls `phone` to the element that best matches `label` and outlines it; false when nothing visible matches. Must not throw. */
  revealInPhone?: (phone: WebContents, label: string, ring?: string) => Promise<boolean>;
  /** Takes off the ring revealInPhone left. Must not throw. */
  releaseInPhone?: (phone: WebContents) => Promise<void>;
  /** Announces a miss (or clears it) to the panel's notice. */
  emitFocus?: (event: PhoneFocusEvent) => void;
  /** `goal` lets a sign-in page the goal supplies a login for through without a hand-off; a fake that ignores it is fine. */
  navigate: (target: WebContents, url: string, goal?: string) => Promise<void>;
  /** `goal` lets the excerpt include the page text that mentions it; a fake that ignores it is fine. */
  buildDigest: (target: WebContents, goal?: string) => Promise<ActionDigest>;
  /** The person's search engine, whose searches the run may make; absent means DuckDuckGo, the engine when signed out. */
  searchEngine?: () => Promise<SearchEngine>;
  proposeAction: (goal: string, digest: ActionDigest, history: AgentAction[], opts?: ProposeActionOptions) => Promise<AgentAction>;
  /** A string it returns is a remark for the model's next turn (the text a `read` asked for, or what the page did in answer). */
  executeAction: (target: WebContents, action: AgentAction) => Promise<void | string>;
  lastCallStats?: () => ClaudeCallStats | null;
  /** The model a turn runs on. Without it (and `fallbackModel`) a stuck turn is final. */
  activeModel?: () => string;
  /** The model to retry a stuck turn on once, or null when the active model has none. */
  fallbackModel?: (model: string) => string | null;
  /**
   * Overrides OVERALL_TIMEOUT_MS for this one run. Omitted in production --
   * liveDeps never sets it, so the real wiring always gets its mode's true
   * deadline -- and exists only so test/act-service.test.ts can force the
   * overall-timeout branch deterministically (a negative or near-zero value
   * expires the deadline before the loop's first check) instead of needing a
   * real 60-second sleep to prove that path calls onProgress at all.
   */
  overallTimeoutMs?: number;
  /** Optional -- omitted under test (no real window to photograph). Must never throw; startRun treats a rejection as "no screenshot this turn", not a failed turn. */
  captureScreenshot?: (target: WebContents) => Promise<string | undefined>;
  /**
   * Optional -- best-effort, local-only persistence of a per-turn
   * screenshot for later playback (never sent anywhere; see
   * playback-store.ts). Must never throw: startRun swallows a rejection the
   * same way a captureScreenshot-style dep would, so a capture or disk
   * failure never fails a turn or the run. Omitted under test (no real
   * window or store).
   */
  persistTurn?: (target: WebContents, runId: string, turn: number, meta: { goal: string; url: string; moneyMode: boolean }) => Promise<void>;
  destroy: (target: WebContents) => void;
  /**
   * The blocklists: the hit for a destination the Assistant must not land on, or null. Absent means no filtering
   * (a CLI probe with no store, most tests). Never called for a person's own browsing.
   */
  checkUrl?: (url: string, opts: { allowAdult: boolean }) => Promise<BlockHit | null>;
  /** Whether an adult list has ever loaded; when false (and the run does not allow adult sites) the run says so on its first event. */
  adultFilterAvailable?: () => boolean;
  /** Where the page actually is now, so a redirect to a listed host is caught after the navigation. */
  currentUrl?: (target: WebContents) => string;
  /** Announces the 'blocked' wall to the renderer. */
  emitWall?: (event: WallEvent) => void;
  /**
   * Screenshot-assisted last-chance turn, tried once right before the loop
   * would otherwise resolve 'stuck' (never on the happy path) — see
   * startRun's `finishStuck`. All three are optional and gated in that
   * order: no permission check means the feature is off (exactly the
   * pre-this-entry behavior); permission denied or a missing/failed capture
   * also just falls through to 'stuck', same as today. Kept as three
   * separate fields, matching buildDigest/proposeAction/executeAction's own
   * fakeable pattern, so a test can assert each one's call count
   * independently (see test/act-service.test.ts).
   *
   * Takes NO argument: the native consent dialog this backs (screenshot-redact.ts's
   * checkScreenshotPermission) needs a real BrowserWindow parent, which is
   * never the acted-upon target once that target can be the user's own
   * shared `<webview>` (a guest WebContents, not a top-level window) -- it's
   * bound to the app's own mainWindow at liveDeps() construction time
   * instead, so there is no acted-upon value for a caller to accidentally
   * pass here even by mistake.
   */
  checkScreenshotPermission?: () => Promise<boolean>;
  /**
   * Overrides SCREENSHOT_PERMISSION_TIMEOUT_MS for this run only -- absent
   * (the real, non-test wiring: liveDeps never sets it) means the real
   * constant applies. Exists purely so a test can prove the ceiling itself
   * actually fires end-to-end, through finishStuck, without a real 30s wait
   * (test/act-service.test.ts) -- not a knob any real caller should ever
   * need to touch.
   */
  screenshotPermissionTimeoutMs?: number;
  /**
   * The `look` action (addons/assistant/main/electron/look.ts): captures one listed picture or chart, redacted, for the model's next turn.
   * Absent means the model is never offered look. Must not throw; failures come back as `{ ok: false, error }`,
   * which the model is told. Needs no permission prompt: nothing is captured unless the model asks, the box is
   * redacted like the stuck-run screenshot, and a run gets MAX_LOOKS_PER_RUN.
   */
  look?: (target: WebContents, digest: ActionDigest, ref: string, extra?: readonly PrivatePattern[]) => Promise<LookResult>;
  captureAnnotatedScreenshot?: (target: WebContents, digest: ActionDigest, extra?: readonly PrivatePattern[]) => Promise<ScreenshotCapture | null>;
  /** The consent guard (addons/assistant/act/consent.ts): the banner around a control whose name answers yes. Absent: no guard; a throw refuses. */
  consentContext?: (target: WebContents, ref: string) => Promise<ConsentContext | null>;
  /** The guard's second check (addons/assistant/act/consent-deny.ts) for every other click, and the stored-consent read after one. Absent: not checked. */
  consentPress?: ConsentPressReaders;
  /** The person's "accept cookies when a site won't work otherwise" setting; absent or false means never accept. */
  acceptCookiesWhenNeeded?: () => boolean;
  /** Clears cookies and site storage for these origins (cookies at the registrable domain). Called once, at run end. */
  clearSiteData?: (origins: string[]) => Promise<void>;
  proposeActionWithScreenshot?: (
    goal: string,
    digest: ActionDigest,
    history: AgentAction[],
    screenshot: ScreenshotCapture,
    opts?: ProposeActionOptions,
  ) => Promise<AgentAction>;
}

/**
 * What the app's `act:start` handler adds beyond the goal and url: the visible `<webview>` for the loop to drive, and
 * the main window to parent the screenshot-permission dialog on. Ignored when a caller supplies `deps` (tests do), and
 * absent on a CLI probe run (`electron . --act`), which has no window.
 */
export interface LiveRunTarget {
  sharedTarget?: WebContents;
  /** Where a focus notice for the shared panel goes (the renderer, in the app). */
  onFocus?: (event: PhoneFocusEvent) => void;
  /** Called with the panel before the run loads a page in it itself, so the reload gate counts that as no one's attempt. */
  beforePhoneLoad?: (phone: WebContents) => void;
  permissionDialogParent?: BrowserWindow | null;
}

/** Per-run choices the person makes when starting an adventure. */
export interface RunOptions {
  /** Let the model see password, card and one-time-code values. Off unless the person allowed it for this run. */
  allowSecrets?: boolean;
  /** Let the run land on adult sites. Off unless the person allowed it for this adventure. */
  allowAdult?: boolean;
  /** Fast or Accurate: sets the step cap and the overall deadline. Fast unless the person chose otherwise. */
  mode?: RunMode;
  /** Finish a stuck run on Sonnet, paid from credits; the allowance server refuses it without them. */
  rescue?: boolean;
  /** The other web panels open in the run's workspace, read once when the run starts so the model can take them into account. */
  openPages?: readonly WebContents[];
  /** The ones of `openPages` the person ticked: only these give the model their address and text. */
  readPages?: readonly WebContents[];
  /** Sites the person took off the run's named sites before it started; they ask like any other site. */
  removedSites?: readonly string[];
  /** The Assistant's runs before this one, told to the model so a request can refer back to them. */
  recentRuns?: readonly RecentRun[];
}
