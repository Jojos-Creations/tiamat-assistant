/**
 * Which spaces hold an Assistant task the person has not looked at since it ended or stopped to ask them something. The space row
 * reads it to draw a dot on the space's pill; useTaskEndCue writes it.
 */
import { useSyncExternalStore } from 'react';

/** `done`: a task ended there. `needs`: a task there waits on the person (a sign in, a check); it outranks `done`. */
export type SpaceCue = 'done' | 'needs';

let cues: ReadonlyMap<string, SpaceCue> = new Map();
const listeners = new Set<() => void>();
const emit = (): void => {
  for (const l of [...listeners]) l();
};
export const subscribe = (l: () => void): (() => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** Marks the space `spaceId`. */
export function setSpaceCue(spaceId: string, cue: SpaceCue): void {
  if (cues.get(spaceId) === cue) return;
  const next = new Map(cues);
  next.set(spaceId, cue);
  cues = next;
  emit();
}

/** Clears the mark on `spaceId`, or only a mark of kind `only` when given. */
export function clearSpaceCue(spaceId: string, only?: SpaceCue): void {
  const now = cues.get(spaceId);
  if (now === undefined || (only !== undefined && now !== only)) return;
  const next = new Map(cues);
  next.delete(spaceId);
  cues = next;
  emit();
}

/** The marked spaces, as a snapshot. */
export const spaceCues = (): ReadonlyMap<string, SpaceCue> => cues;

/** The mark on `spaceId`, re-rendering when it changes. */
export function useSpaceCue(spaceId: string): SpaceCue | undefined {
  return useSyncExternalStore(subscribe, () => cues.get(spaceId), () => undefined);
}

/** True while any space is marked, re-rendering when that changes. */
export function useAnySpaceCue(): boolean {
  return useSyncExternalStore(subscribe, () => cues.size > 0, () => false);
}

/** Clears every mark, so one test's marks do not show in the next. */
export function resetSpaceCuesForTests(): void {
  cues = new Map();
  emit();
}
