/**
 * The pause before paying, in the run: every action that is about to reach the page is judged first (addons/assistant/act/pay-step.ts),
 * and one that would take a pay, buy, send or delete step waits for the person's own answer. Only 'continue' lets it
 * through, for that one action. No answer, no one to ask, a stopped run or a run out of time all end without the press.
 */

import type { WebContents } from 'electron';
import { isMoneyStep, mustReadPress, needsPressContext, PAUSE_NOTICES, type PauseAnswer, type PressContext, type StepAsk } from '../../act/pay-step.js';
import type { PausedAsk } from '../../act/pause-ask.js';
import type { Granularity } from '../../act/site-boundary.js';
import type { SiteReceipt } from '../../act/site-step.js';
import type { ActionDigest, AgentAction } from '../../act/types.js';
import { askAndWait, type RunClock } from './act-ask.js';
import type { PageMove } from './act-nav-hooks.js';
import { guardHold, judgeSafely } from './hold-guard.js';

/** On the event of a step that asked about another site or a post: what was asked, the address and the answer. Never shown to the model. */
export interface SiteProgress {
  site?: SiteReceipt;
}

/** What the run needs for the pause; both are part of RunDeps. */
export interface StepPauseDeps {
  /** A test shortens the time a site card waits for the person; production leaves the card's own limit. */
  siteCardWaitMs?: number;
  /** Whether the session holds cookies a request to `url` would carry, so the card can say the person is signed in there. Absent means not known. */
  hasLogins?: (target: WebContents, url: string) => Promise<boolean>;
  /** Judges the moves the page makes by itself (a script, a refresh, a redirect, a post into a frame) in the driver before their requests go, until the returned release is called. Absent under test. */
  guardNavigation?: (target: WebContents, guard: (move: PageMove) => boolean) => () => void;
  /** The bench's choice of what counts as one site; absent for every person's run, which uses the run's own. */
  siteGranularity?: Granularity;
  /** Lets the run's session carry the person's logins for `url`'s site. Absent where a run has no session of its own to put them in (a test's stand-in), so a card never offers it. */
  useLogins?: (target: WebContents, url: string, guarded?: ReadonlySet<string>) => Promise<void>;
  /** Reads what a submit or Enter at `ref` would press. Absent only under test (the digest's names alone are judged); a throw is a press that could not be read, which is asked about. */
  pressContext?: (target: WebContents, ref: string, kind: 'click' | 'submit' | 'enter') => Promise<PressContext>;
  /**
   * Shows the person the step and resolves with their answer; resolves 'stop' when `signal` aborts. Absent means
   * there is no one to ask (a run with no app window), and the run ends at the step instead of taking it.
   */
  askPerson?: (ask: PausedAsk, signal: AbortSignal) => Promise<PauseAnswer>;
  /**
   * Whether the person may let the Assistant press a pay or buy step. False hands every such step back: the card offers
   * only to finish it themselves or stop, and a 'continue' that arrives anyway is taken as 'mine'. Absent means allowed.
   */
  payingAllowed?: () => boolean;
}

/** What the loop does with an action after the pause has looked at it. */
export type Held =
  /** `instead` is what to carry out in place of the action (a click on a link opens the address the card showed); `site` is the receipt of a card the person said yes to. */
  | { kind: 'go'; instead?: AgentAction; site?: SiteReceipt }
  /** The run ends here without the press. `notice` goes on the run's last event; none when the person stopped it. */
  | { kind: 'end'; result: 'stopped' | 'stuck'; notice?: string; timedOut?: true; site?: SiteReceipt }
  /** The page changed while the person was asked, so what they allowed is not what would be pressed. */
  | { kind: 'refuse'; reason: string };

export interface StepPauseOptions {
  deps: StepPauseDeps & { buildDigest: (target: WebContents, goal?: string) => Promise<ActionDigest> };
  target: WebContents;
  /** The run's own abort: Stop, or a newer run. */
  signal: AbortSignal;
  /** When the run's time is up, or the run's clock when a card may stop it. Waiting for the person at a pay step does not move it. */
  deadline: number | RunClock;
  /** Points the person's panel at the control, where the run has one; given `held`, rings that control until the release it returns. */
  show?: (action: AgentAction, digest: ActionDigest, held?: string) => (() => void) | undefined;
}

const sameControl = (a: { role: string; name: string } | undefined, b: { role: string; name: string; enabled: boolean } | undefined): boolean =>
  a !== undefined && b !== undefined && b.enabled && a.role === b.role && a.name === b.name;

/** What a press would do, read from the live page; `undefined` when the action presses nothing or the run cannot read. */
export type PressRead = PressContext | 'unread' | undefined;

/** Reads the press `action` makes, or says it could not be read; a read that must not fail asks when it does. */
export async function readPress(deps: Pick<StepPauseDeps, 'pressContext'>, target: WebContents, action: AgentAction, el: ActionDigest['elements'][number] | undefined): Promise<PressRead> {
  if (!deps.pressContext || !el || !action.ref || !needsPressContext(action, el)) return undefined;
  const must = mustReadPress(action, el);
  return deps.pressContext(target, action.ref, action.type === 'click' ? 'click' : action.type === 'submit' ? 'submit' : 'enter').catch((): 'unread' | undefined => (must ? 'unread' : undefined));
}

/** The pause for one run: call it with each action right before the action is carried out. `read` is the press as the gate already read it. */
export function stepPause(o: StepPauseOptions): (action: AgentAction, digest: ActionDigest, read?: { context: PressRead }) => Promise<Held> {
  const { deps, target, signal } = o;
  const until = (): number => (typeof o.deadline === 'number' ? o.deadline : o.deadline.deadline);
  return guardHold<{ context: PressRead }>(async (action, digest, read) => {
    const el = digest.elements.find((e) => e.ref === action.ref);
    const context = read ? read.context : await readPress(deps, target, action, el);
    const judged = judgeSafely(action, digest, context);
    if (!judged) return { kind: 'go' };
    const handBack = isMoneyStep(judged.kind) && deps.payingAllowed?.() === false;
    const ask: StepAsk = handBack ? { ...judged, handBack: true } : judged;
    if (signal.aborted) return { kind: 'end', result: 'stopped' };
    if (!deps.askPerson) return { kind: 'end', result: 'stuck', notice: PAUSE_NOTICES.nobody };

    const release = o.show?.(action, digest, ask.control);
    let asked: Awaited<ReturnType<typeof askAndWait>>;
    try {
      asked = await askAndWait(deps.askPerson, ask, signal, until());
    } finally {
      release?.();
    }
    const { answer, timedOut } = asked;
    // The race already answers 'stop' for a stopped run; this does not lean on which promise settled first.
    if (signal.aborted) return { kind: 'end', result: 'stopped' };
    if (timedOut || Date.now() > until()) return { kind: 'end', result: 'stuck', notice: PAUSE_NOTICES.timeout, timedOut: true };
    if (answer === 'mine' || (handBack && answer === 'continue')) return { kind: 'end', result: 'stopped', notice: PAUSE_NOTICES.mine };
    if (answer !== 'continue') return { kind: 'end', result: 'stopped' };

    // The person allowed one control by its name. A page that changed meanwhile gets a fresh look, and a fresh ask.
    if (el && action.ref) {
      let now: ActionDigest;
      try {
        now = await deps.buildDigest(target);
      } catch {
        return { kind: 'refuse', reason: 'refused: the page could not be read again after the person answered, so the step was not taken. Look at the page again.' };
      }
      if (!sameControl(el, now.elements.find((e) => e.ref === action.ref))) {
        return { kind: 'refuse', reason: 'refused: the page changed while the person was asked, so the step they allowed was not taken. Look at the page again.' };
      }
      // Reading the page takes a moment, and Stop pressed in it still comes before the press.
      if (signal.aborted) return { kind: 'end', result: 'stopped' };
    }
    return { kind: 'go' };
  });
}

/** What the run's event for a held action says; null when the person stopped the run, which reports nothing more. */
export function heldReport(held: Exclude<Held, { kind: 'go' }>): { rejected?: true; reason?: string; notice?: string; stuckReason?: 'timeout'; site?: SiteReceipt } | null {
  if (held.kind === 'refuse') return { rejected: true, reason: held.reason };
  if (held.notice === undefined) return held.site ? { site: held.site } : null;
  return { rejected: true, reason: held.notice, notice: held.notice, ...(held.timedOut ? { stuckReason: 'timeout' as const } : {}), ...(held.site ? { site: held.site } : {}) };
}

export { answerPause, windowAsker, type PauseEvent } from './act-window-asker.js';
