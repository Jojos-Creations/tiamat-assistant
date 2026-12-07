/** A run's loop with every dependency faked, shared by the site gate's tests: each test asserts what reached the page and what the person was shown. */
import { startRun } from '../../main/electron/act-service.js';
import type { RunDeps, RunProgress } from '../../main/electron/act-run-types.js';
import type { PauseAnswer, PressContext } from '../../act/pay-step.js';
import { isSiteAsk } from '../../act/pause-ask.js';
import type { PausedAsk } from '../../act/pause-ask.js';
import type { SiteAsk } from '../../act/site-step.js';
import type { PageMove } from '../../main/electron/act-nav-hooks.js';
import type { FollowGate } from '../../main/electron/follow-gate.js';
import type { ActionDigest, AgentAction, DigestElement } from '../../act/types.js';

export const FAKE_WC = {} as unknown as import('electron').WebContents;
const FAKE_PHONE = { id: 7, isDestroyed: () => false } as unknown as import('electron').WebContents;
export const A = 'https://a.example/';
export const B = 'https://b.example/';

export const el = (ref: string, role: string, name: string, extra: Partial<DigestElement> = {}): DigestElement => ({ ref, role, name, visible: true, enabled: true, ...extra });

export interface Rig {
  deps: RunDeps;
  executed: AgentAction[];
  navigated: string[];
  asks: PausedAsk[];
  progress: RunProgress[];
  /** Moves the page, as a redirect or a script would. */
  land: (url: string) => void;
  /** What the driver's hooks ask of the gate: true lets the move through. Null while no run holds the window. */
  hook: ((move: PageMove) => boolean) | null;
  /** The logins the run was asked to carry over, by address. */
  logins: string[];
  /** The guarded set each of those carried, in the same order. */
  loginSets: (readonly string[] | undefined)[];
  /** How the person's panel and the driver follow each other, once the run has set it up. */
  follow: FollowGate | null;
  run: (goal?: string, start?: string, options?: Parameters<typeof startRun>[5]) => ReturnType<typeof startRun>;
}

export function rig(o: {
  proposals: AgentAction[];
  elements?: (url: string) => DigestElement[];
  answers?: PauseAnswer[] | ((ask: PausedAsk) => PauseAnswer);
  /** What an action does to where the page is (a redirect); the default is a navigate landing where it was sent. */
  afterExecute?: (action: AgentAction, land: (url: string) => void) => void;
  press?: PressContext;
  start?: string;
  noAsker?: boolean;
  cardWaitMs?: number;
  overallTimeoutMs?: number;
  askDelayMs?: number;
  /** Offers "Use my logins there": the run's session can carry the person's logins. */
  withLogins?: boolean;
  /** The run works for a panel of the person's, so following is set up. */
  withPhone?: boolean;
  signedIn?: (url: string) => boolean;
}): Rig {
  let landed = o.start ?? A;
  let turn = 0;
  const answers = [...(Array.isArray(o.answers) ? o.answers : [])];
  const r: Rig = {
    executed: [],
    navigated: [],
    asks: [],
    progress: [],
    land: (u) => {
      landed = u;
    },
    hook: null,
    logins: [],
    loginSets: [],
    follow: null,
    run: (goal = 'look around', start = o.start ?? A, options) => startRun(goal, start, (p) => r.progress.push(p), r.deps, undefined, options),
    deps: undefined as unknown as RunDeps,
  };
  r.deps = {
    openTarget: () => ({ webContents: FAKE_WC, shared: false, ...(o.withPhone ? { phone: FAKE_PHONE } : {}) }),
    ...(o.withPhone ? { followPhone: (_d: unknown, _p: unknown, gate?: FollowGate) => ((r.follow = gate ?? null), () => {}) } : {}),
    navigate: async (_t, url) => {
      r.navigated.push(url);
      landed = url;
    },
    buildDigest: async () => ({ url: landed, title: 'page', excerpt: 'text', elements: o.elements?.(landed) ?? [] }),
    proposeAction: async () => o.proposals[turn++] ?? { type: 'done', value: 'ok' },
    executeAction: async (_t, action) => {
      r.executed.push(action);
      if (o.afterExecute) o.afterExecute(action, r.land);
      else if (action.type === 'navigate') landed = action.value!;
    },
    destroy: () => {},
    guardNavigation: (_t, guard) => {
      r.hook = guard;
      return () => {
        r.hook = null;
      };
    },
    ...(o.withLogins ? { useLogins: async (_t: unknown, url: string, guarded?: ReadonlySet<string>) => void (r.logins.push(url), r.loginSets.push(guarded && [...guarded])) } : {}),
    ...(o.signedIn ? { hasLogins: async (_t: unknown, url: string) => o.signedIn!(url) } : {}),
    currentUrl: () => landed,
    searchEngine: async () => 'duckduckgo',
    ...(o.press ? { pressContext: async () => o.press! } : {}),
    ...(o.cardWaitMs !== undefined ? { siteCardWaitMs: o.cardWaitMs } : {}),
    ...(o.overallTimeoutMs !== undefined ? { overallTimeoutMs: o.overallTimeoutMs } : {}),
    ...(o.noAsker
      ? {}
      : {
          askPerson: async (ask) => {
            r.asks.push(ask);
            if (o.askDelayMs) await new Promise((res) => setTimeout(res, o.askDelayMs));
            return typeof o.answers === 'function' ? o.answers(ask) : (answers.shift() ?? 'stop');
          },
        }),
  };
  return r;
}



export const siteAsks = (r: Rig): SiteAsk[] => r.asks.filter(isSiteAsk);
export const last = (r: Rig): RunProgress => r.progress.at(-1)!;
