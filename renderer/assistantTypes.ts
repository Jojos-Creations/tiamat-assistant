/** What the Assistant's main process reports to its window code: the Browser's bridge carries these as unknown payloads, and the add-on types them here. */

/** Mirrors actuate.ts's WallEvent. */
export type WallEvent =
  | { type: 'wall-detected'; kind: 'login' | 'challenge' | 'blocked'; reason: string; url: string }
  | { type: 'wall-resumed'; kind: 'login' | 'challenge' | 'blocked'; url: string }
  | { type: 'wall-timeout'; kind: 'login' | 'challenge' | 'blocked'; url: string };

/** `configured`: this build has an allowance server; without one, Settings shows nothing about free adventures. */
export interface AllowanceStatus {
  configured: boolean;
  signedIn: boolean;
  /** Running on a guest profile: a few adventures before signing in. */ guest?: boolean;
  adventuresLeft: number | null;
  /** `paid`: has credits. `alpha`: joined the alpha; `strongModels` opens its model choice after `strongAfterRuns` finished runs. */
  paid?: boolean; alpha?: boolean; strongModels?: boolean; alphaRunsDone?: number; strongAfterRuns?: number; codeMessage?: string; /** The account's invite while invites are on. */ referral?: { code: string; runs: number; afterAdventures: number; thisYear: number; yearCap: number }; /** An alpha tester's code that lets friends into the alpha. */ alphaInvite?: { code: string };
  /** Credits are cents of price; mirrors main/electron/allowance-credits.ts's Credits. */
  credits?: number; bonusCredits?: number; planRenews?: string; /** The running monthly plan's credits a month, and the levels on sale (cheapest first). */ planLevel?: number; planLevels?: { item: `plan-${number}`; credits: number }[]; planCanceled?: boolean; haikuUntil?: string; liteMonthCredits?: number; liteAutoRenew?: boolean; adsOffUntil?: string; sells?: string[]; /** Own daily limit on credit spending (0: none), and what credits paid today. */ dailyLimitCredits?: number; spentTodayCredits?: number; /** While the reward ad is on: when this account may next roll its die (ISO). */ rewardRollAt?: string; /** Every run is on Haiku and nothing is sold, except to sandbox test buyers (see `sells`). */ haikuOnly?: boolean;
  /** The sign-in choices this build offers, in the order Settings shows them. */
  providers: Array<'apple' | 'google' | 'email'>;
  /** Finished adventures are counted with the site's name, not only anonymously. */ shareDomains?: boolean; /** They came with the Tiamat sign-in. */ viaTiamat?: boolean;
}

/** One step of a failure report, as the person sees it before sending. */
export interface FailureReportStep {
  turn: number;
  url: string;
  title: string;
  action?: { type: string; ref?: string; value?: string };
  reason?: string;
  error?: string;
}

/** What the "Send this failure report" dialog sends; the main process shrinks the screenshots and adds the app version. */
export interface FailureReportDraft {
  goal: string;
  startUrl: string;
  result: string;
  mode: 'fast' | 'accurate';
  steps: FailureReportStep[];
  screenshots: { turn: number; png: string }[];
  note?: string;
}

/** One recorded acting run's playback metadata -- mirrors electron/playback-store.ts's PlaybackRunMeta. Screenshots themselves are fetched one at a time via act.getRunScreenshot, never bundled in this list. */
export interface PlaybackRunMeta {
  runId: string;
  goal: string;
  url: string;
  startedAt: string;
  turnCount: number;
  bytes: number;
}
