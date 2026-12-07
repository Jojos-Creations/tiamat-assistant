/** What each Assistant panel's field holds, kept outside the panel so the panel can answer it (a hint) before the task is sent. */
import { useState, useSyncExternalStore } from 'react';

const drafts = new Map<string, string>();
const listeners = new Set<() => void>();

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

function setDraft(assistantId: string, text: string): void {
  if ((drafts.get(assistantId) ?? '') === text) return;
  drafts.set(assistantId, text);
  for (const l of [...listeners]) l();
}

/** The field's text for Assistant panel `assistantId`, as `useState` would give it, but readable by `useDraftMatches`. */
export function useDraft(assistantId: string): [string, (text: string) => void] {
  const text = useSyncExternalStore(subscribe, () => drafts.get(assistantId) ?? '', () => '');
  const [set] = useState(() => (next: string) => setDraft(assistantId, next));
  return [text, set];
}

/** Whether the field's text is for `test`, re-rendering only when the answer changes rather than on every key. */
export function useDraftMatches(assistantId: string, test: (draft: string) => boolean): boolean {
  return useSyncExternalStore(subscribe, () => test(drafts.get(assistantId) ?? ''), () => false);
}

/** Sets a field's text from outside the panel; for tests. */
export const setDraftForTests = setDraft;

/** Forgets every field, so one test's Assistant does not answer for the next. */
export function resetDraftsForTests(): void {
  drafts.clear();
}
