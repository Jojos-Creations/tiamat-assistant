/**
 * Asking the person one thing and waiting for the answer, for every card a run raises: the pay pause, a move to another
 * site, a post. The waiting is the same for all of them, so a run cannot be held by an asker that never settles or
 * answer after it was stopped.
 */
import type { PauseAnswer } from '../../act/pay-step.js';
import type { PausedAsk } from '../../act/pause-ask.js';

/** The time a run has left. A card that does not use the run's time pushes the deadline out by the time it waited. */
export class RunClock {
  constructor(public deadline: number) {}
  extend(ms: number): void {
    this.deadline += Math.max(0, ms);
  }
}

export type Asker = (ask: PausedAsk, signal: AbortSignal) => Promise<PauseAnswer>;

export interface Asked {
  /** 'stop' when the run was stopped or `until` passed. */
  answer: PauseAnswer;
  timedOut: boolean;
  /** How long the person was waited for. */
  waited: number;
}

/** Shows `ask` and resolves with the person's answer, or 'stop' when `signal` aborts or `until` (a time in ms) passes. */
export async function askAndWait(askPerson: Asker, ask: PausedAsk, signal: AbortSignal, until: number): Promise<Asked> {
  const waiting = new AbortController();
  const stop = (): void => waiting.abort();
  signal.addEventListener('abort', stop, { once: true });
  let timedOut = false;
  const started = Date.now();
  const timer = setTimeout(() => {
    timedOut = true;
    waiting.abort();
  }, Math.max(0, until - started));
  try {
    // Raced with the abort itself, so an asker that never settles cannot hold the run or answer after it was stopped.
    const answer = await Promise.race([
      askPerson(ask, waiting.signal).catch((): PauseAnswer => 'stop'),
      new Promise<PauseAnswer>((resolve) => waiting.signal.addEventListener('abort', () => resolve('stop'), { once: true })),
    ]);
    return { answer, timedOut, waited: Date.now() - started };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
  }
}
