/** The Assistant's main process as a window file sees it, and the builders that reach it through the Browser's generic add-on channel. */
import type { Bridge } from 'tiamat-renderer-host';
import type { AllowanceStatus, FailureReportDraft, PlaybackRunMeta, WallEvent } from './assistantTypes.js';
import type { RecentRun } from '../act/recent-runs.js';
import type { PauseAnswer, PausedAsk } from '../act/pause-ask.js';
import type { GuardedBridge } from './guardedBridge.js';
import type { KeyBoxBridge } from './keyBoxBridge.js';
import type { RunProgress, RunResult } from './actTypes.js';

/** What the Assistant's main process answers to `act:*`. */
export interface ActApi {
  /** Read-back for local-only session playback; recording is a side effect of a run. Screenshots never leave the machine. */
  listRuns(): Promise<PlaybackRunMeta[]>;
  /** Returns a `data:image/png;base64,...` URL, or null if that run/turn was never recorded (or has since been pruned). */
  getRunScreenshot(runId: string, turn: number): Promise<string | null>;
  /**
   * Aborts any run already in flight, then runs the digest/propose/execute loop toward `goal`, starting at `url`.
   * `webviewId` is the visible `<webview>`'s `getWebContentsId()`: omitted, the loop opens its own hidden window;
   * supplied, it acts on that visible WebContents so a human can watch and click into the same page.
   */
  start(goal: string, url: string, webviewId?: number, options?: { allowSecrets?: boolean; allowAdult?: boolean; mode?: 'fast' | 'accurate'; rescue?: boolean; removedSites?: string[]; openPages?: number[]; readPages?: number[]; recentRuns?: RecentRun[] }): Promise<RunResult>;
  /** Aborts the in-flight run, if any. */
  cancel(): Promise<void>;
  /** Money mode's Turn off: the in-flight run sees passwords and card numbers hidden again from its next read. Absent from older bridges. */
  withholdSecrets?(): Promise<void>;
  /** Lets the in-flight run's Assistant see the private page at `url`, amounts and names included, from its next step to the run's end. */
  showPrivatePage(url: string): Promise<void>;
  /** Subscribe to progress from whichever run is currently in flight; returns an unsubscribe function. */
  onProgress(callback: (progress: RunProgress) => void): () => void;
  /** Subscribe to the in-flight run's wall hand-offs; returns an unsubscribe function. */
  onWall(callback: (wall: WallEvent) => void): () => void;
  /** Subscribe to the step the run stops before and asks about (`null` when the ask is over); returns an unsubscribe function. */
  onPause(callback: (pause: (PausedAsk & { id: string }) | null) => void): () => void;
  /** The person's answer to the ask with this id. Resolves false when nothing with that id is being asked. */
  answerPause(id: string, answer: PauseAnswer): Promise<boolean>;
  /** Subscribe to a panel's run view opening (`open`) and closing, with the page it ended on. Absent from older bridges. */
  onRunView?(callback: (view: { panelWebContentsId: number; open: boolean; url?: string }) => void): () => void;
}


/** Free adventures on the Assistant's own key: a few as a guest, more after signing in. */
export interface AllowanceApi {
  status(): Promise<AllowanceStatus>;
  signIn(provider: 'apple' | 'google'): Promise<AllowanceStatus>;
  emailStart(email: string): Promise<void>;
  emailFinish(email: string, code: string): Promise<AllowanceStatus>;
  signOut(): Promise<AllowanceStatus>;
  /** One finished adventure's anonymous summary (act/outcome.ts's summarizeRun); never fails visibly. */
  outcome?(summary: unknown, startUrl: string): Promise<void>;
  report?(report: FailureReportDraft): Promise<void>;
  setShareDomains?(on: boolean): Promise<AllowanceStatus>;
  /** Joins the alpha with an invite code; rejects with a sentence for the person. */
  joinAlpha?(code: string): Promise<AllowanceStatus>;
  /** Opens the checkout for a pack (1-4) or a plan in the browser, changes a running plan's level, or buys Lite from credits or sets its renewal. */
  buy?(item: 'pack' | `plan-${number}` | 'lite-quarter' | 'lite-year' | 'lite' | 'lite-renew-on' | 'lite-renew-off', quantity: number): Promise<void>;
  /** Sets the person's own daily limit on credit spending, in credits (0: none). */
  setDailyLimit?(credits: number): Promise<AllowanceStatus>;
  /** Rolls the reward ad's die on the server, which adds that many free adventures (1-6). */
  rollReward?(): Promise<{ rolled: number; adventuresLeft: number }>;
  /** The week's public success rate, or null while too few adventures. */
  successRate?(): Promise<{ rate: number; adventures: number; days: number } | null>;
}

/** `hasKey`: an own key is active; `envKey`: ANTHROPIC_API_KEY is set; `funded`: free adventures run without a key. */
export interface ByokApi {
  status(): Promise<{ hasKey: boolean; envKey?: boolean; funded?: boolean }>;
}

/** The Assistant's model (act/models.ts ids); `get` is null until the person has chosen one. */
export interface ModelApi {
  get(): Promise<string | null>;
  set(model: string): Promise<void>;
  /** Whether the person may pick: on their own key, or with bought tokens. */
  canChoose?(): Promise<boolean>;
  /** Speed vs smartness (act/models.ts ACT_EFFORT_CHOICES ids); null until chosen. */
  getEffort?(): Promise<string | null>;
  setEffort?(effort: string): Promise<void>;
}

/** Whether the Assistant may accept a cookie banner that offers no way to decline. */
export interface ConsentApi {
  get(): Promise<boolean>;
  set(on: boolean): Promise<void>;
}

/** Everything of the Assistant's main process a window file may call. */
export type AssistantApi = { act: ActApi; keys?: KeyBoxBridge; allowance?: AllowanceApi; byok: ByokApi; model: ModelApi; consent: ConsentApi; guardedSites?: GuardedBridge };

type Calls = Pick<NonNullable<Bridge['addons']>, 'call' | 'on'>;

/** The Assistant's namespaces over the Browser's add-on channel: each method is one `call`, each subscription one `on`. */
export function assistantApi({ call, on }: Required<Calls>): AssistantApi {
  const c = (channel: string) => (...args: unknown[]) => call(channel, ...args);
  const sub = (channel: string) => (callback: (payload: never) => void) => on(channel, callback as (payload: unknown) => void);
  return {
    byok: { status: c('byok:status') } as ByokApi,
    keys: { list: c('keys:list'), save: c('keys:save'), activate: c('keys:activate'), remove: c('keys:remove'), findLocal: c('local-ai:find'), useLocal: c('local-ai:use') } as unknown as KeyBoxBridge,
    allowance: {
      status: c('allowance:status'), signIn: c('allowance:sign-in'), emailStart: c('allowance:email-start'), emailFinish: c('allowance:email-finish'),
      signOut: c('allowance:sign-out'), outcome: c('allowance:outcome'), report: c('allowance:report'), setShareDomains: c('allowance:share-domains'),
      joinAlpha: c('allowance:join-alpha'), buy: c('allowance:buy'), setDailyLimit: c('allowance:daily-limit'), rollReward: c('allowance:reward-roll'),
      successRate: c('allowance:success-rate'),
    } as AllowanceApi,
    model: { get: c('model:get'), set: c('model:set'), canChoose: c('model:can-choose'), getEffort: c('effort:get'), setEffort: c('effort:set') } as ModelApi,
    consent: { get: c('consent:get'), set: c('consent:set') } as ConsentApi,
    guardedSites: { list: c('guarded-sites:list'), add: c('guarded-sites:add'), remove: c('guarded-sites:remove') } as GuardedBridge,
    act: {
      start: c('act:start'), cancel: c('act:cancel'), withholdSecrets: c('act:withhold-secrets'), showPrivatePage: c('act:show-private-page'),
      answerPause: c('act:pause-answer'), listRuns: c('act:listRuns'), getRunScreenshot: c('act:getRunScreenshot'),
      onProgress: sub('act-progress'), onWall: sub('act-wall'), onPause: sub('act-pause'), onRunView: sub('act-run-view'),
    } as unknown as ActApi,
  };
}

/** What a device with no add-on channel (the phone, which has no main process) answers, so the Assistant's screens draw as inert. */
export function inertApi(): Pick<AssistantApi, 'byok' | 'model' | 'consent'> & { act: Pick<ActApi, 'listRuns' | 'getRunScreenshot'> } {
  return {
    byok: { status: async () => ({ hasKey: false }) },
    model: { get: async () => null, set: async () => {} },
    consent: { get: async () => false, set: async () => {} },
    act: { listRuns: async () => [], getRunScreenshot: async () => null },
  };
}
