/** The step the run in flight has stopped before and asks the person about. One at a time, like the run itself. */
import { useSyncExternalStore } from 'react';
import { bridge } from '../assistantBridge.js';
import type { PauseAnswer, PausedAsk } from '../../act/pause-ask.js';

export type PayPause = PausedAsk & { id: string };

let pause: PayPause | null = null;
let stopListening: (() => void) | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const l of [...listeners]) l();
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  if (stopListening === null) {
    try {
      stopListening =
        bridge().act.onPause?.((event) => {
          pause = event;
          emit();
        }) ?? null;
    } catch {
      // No desktop bridge, so no run can ask.
    }
  }
  return () => listeners.delete(l);
}

export function usePayPause(): PayPause | null {
  return useSyncExternalStore(subscribe, () => pause, () => null);
}

/** Sends the person's answer to the ask on screen. The card goes at once, so one answer is all it can send. */
export function answerPause(answer: PauseAnswer): void {
  const asked = pause;
  if (asked === null) return;
  pause = null;
  emit();
  try {
    void bridge().act.answerPause(asked.id, answer).catch(() => {});
  } catch {
    // No desktop bridge, so nothing was asked.
  }
}

/** Forgets the ask and the bridge listened to, so one test's pause does not show in the next. */
export function resetPayPauseForTests(): void {
  stopListening?.();
  stopListening = null;
  pause = null;
  emit();
}
