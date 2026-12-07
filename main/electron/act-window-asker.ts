/**
 * The app window's side of every card a run raises: the ask goes to the window with an id of its own, and only an answer
 * that names that id, was offered by the card and is not a yes that came too soon is taken.
 */
import { randomUUID } from 'node:crypto';
import type { PauseAnswer } from '../../act/pay-step.js';
import type { PausedAsk } from '../../act/pause-ask.js';
import { ARM_MS, HOLD_MS, needsHold } from '../../act/site-step.js';
import type { Asker } from './act-ask.js';

/** What the app window is sent: the step to ask about, or null when the ask is over. */
export type PauseEvent = (PausedAsk & { id: string }) | null;

let pending: { id: string; settle: (answer: PauseAnswer) => void; offers: readonly PauseAnswer[]; sentAt: number; hold: boolean } | null = null;

const PAY_OFFERS: readonly PauseAnswer[] = ['continue', 'mine', 'stop'];
// Answers that let a step go ahead; the others only end the run or send it back, so they may come at once.
const YES: ReadonlySet<PauseAnswer> = new Set(['continue', 'logins', 'read']);

/**
 * The asker for a run with an app window. One ask at a time, like the run itself. Each ask has an id of its own, so
 * an answer meant for an earlier ask (a second click, a card still on screen) cannot allow a later step.
 */
export function windowAsker(send: (event: PauseEvent) => void, now: () => number = Date.now): Asker {
  return (ask, signal) =>
    new Promise<PauseAnswer>((resolve) => {
      pending?.settle('stop');
      const id = randomUUID();
      const onAbort = (): void => settle('stop');
      const settle = (answer: PauseAnswer): void => {
        if (pending?.id !== id) return;
        pending = null;
        signal.removeEventListener('abort', onAbort);
        send(null);
        resolve(answer);
      };
      pending = { id, settle, offers: 'ask' in ask ? ask.offers : PAY_OFFERS, sentAt: now(), hold: 'hold' in ask && ask.hold === true };
      if (signal.aborted) return settle('stop');
      signal.addEventListener('abort', onAbort, { once: true });
      send({ ...ask, id });
    });
}

/**
 * The person's answer from the app window. False when it answers nothing that is being asked: another ask's id, an
 * answer the card did not offer, or a yes that comes sooner than the card's arming time after the ask was sent.
 */
export function answerPause(id: unknown, answer: unknown, now: number = Date.now()): boolean {
  if (pending === null || typeof id !== 'string' || id !== pending.id) return false;
  if (typeof answer !== 'string' || !pending.offers.includes(answer as PauseAnswer)) return false;
  if (YES.has(answer as PauseAnswer) && now - pending.sentAt < ARM_MS + (needsHold(pending, answer as PauseAnswer) ? HOLD_MS : 0)) return false;
  pending.settle(answer as PauseAnswer);
  return true;
}
