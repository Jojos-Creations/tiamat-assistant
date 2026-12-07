/** Whether a turn's screen may be recorded for playback, and the picture to record. */

import type { ActionDigest } from '../../act/types.js';
import { runSawPrivatePage } from './act-private.js';
import type { RunDeps } from './act-run-types.js';
import type { PlaybackStore } from '../../host-types.js';

/** What the run knows about the screen about to be saved: a private page was read, or money mode or paying is on. */
export interface RecordingContext {
  privatePage: boolean;
  moneyStep: boolean;
}

/**
 * The redacted picture to save, or null when the screen is a private page or a money step, or the redaction could not
 * be verified. `capture` is not called at all in the first two cases, so nothing is read from such a page.
 */
export async function recordableTurn(context: RecordingContext, capture: () => Promise<string | null>): Promise<string | null> {
  if (context.privatePage || context.moneyStep) return null;
  return capture();
}

/** A recording labels no refs, so it needs no digest; the scan still blacks out what the redaction covers. */
const NO_LABELS: ActionDigest = { url: '', title: '', excerpt: '', elements: [] };

/** The run's `persistTurn`: nothing unless recording is on, and no private-page patterns are passed because a run that saw one records nothing. */
export function persistTurnFor(
  store: Pick<PlaybackStore, 'save'>,
  redact: Pick<typeof import('./screenshot-redact.js'), 'captureAnnotatedScreenshot' | 'FULL_VIEWPORT_FRACTION'>,
  payingOn: () => boolean,
  recordingOn: () => boolean,
): NonNullable<RunDeps['persistTurn']> {
  return async (target, runId, turn, meta) => {
    if (!recordingOn() || target.isDestroyed()) return;
    const shot = await recordableTurn({ privatePage: runSawPrivatePage(), moneyStep: meta.moneyMode || payingOn() }, async () =>
      (await redact.captureAnnotatedScreenshot(target, NO_LABELS, redact.FULL_VIEWPORT_FRACTION))?.base64 ?? null);
    if (shot) store.save(runId, turn, `data:image/png;base64,${shot}`, { goal: meta.goal, url: meta.url });
  };
}
