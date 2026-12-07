import type { PauseAnswer, PausedAsk } from '../../act/pause-ask.js';

/** The part of the act bridge that carries the run's pause before a pay, buy, send or delete step. */
export interface PayPauseApi {
  /** Subscribe to the step the run stops before and asks about (`null` when the ask is over); returns an unsubscribe function. */
  onPause(callback: (pause: (PausedAsk & { id: string }) | null) => void): () => void;
  /** The person's answer to the ask with this id. Resolves false when nothing with that id is being asked. */
  answerPause(id: string, answer: PauseAnswer): Promise<boolean>;
}
