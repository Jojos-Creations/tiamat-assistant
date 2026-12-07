/** How a run reads the recording setting. */

import { hostLib } from '../../host-lib.js';
import { persistTurnFor } from './playback-record.js';

/** The run's `persistTurn`, reading the setting on every turn so a change in Settings applies to the run in flight. Off on a new install. */
export function playbackPersist(
  store: Parameters<typeof persistTurnFor>[0],
  redact: Parameters<typeof persistTurnFor>[1],
  payingOn: () => boolean,
): ReturnType<typeof persistTurnFor> {
  return persistTurnFor(store, redact, payingOn, () => hostLib().recording.enabled());
}
