/** Which Assistant panel belongs to which page, and what its field holds: the panel's view and its footer are separate components. */
import { useSyncExternalStore } from 'react';
import type { JsonValue, PanelSummary } from 'phonux';
import { DEFAULT_RUN_CHOICES, type RunChoices } from '../runChoices.js';

export const ASSISTANT_TEMPLATE_ID = 'assistant';

/** What an Assistant panel is opened with: the web panel whose page it works on. */
export interface AssistantParams {
  page: string;
}

/** The web panel an Assistant panel works on, or null for one saved without a page. */
export function assistantPageOf(panel: PanelSummary): string | null {
  const p = panel.params;
  if (!p || typeof p !== 'object' || Array.isArray(p)) return null;
  const { page } = p as Record<string, JsonValue>;
  return typeof page === 'string' && page ? page : null;
}

const byPage = new Map<string, string>();

/** Records that Assistant panel `assistantId` works on `page`, until the returned function is called. */
export function noteAssistant(page: string, assistantId: string): () => void {
  byPage.set(page, assistantId);
  return () => {
    if (byPage.get(page) === assistantId) byPage.delete(page);
  };
}

/** The Assistant panel that works on `page`, if one was opened for it. */
export function assistantFor(page: string): string | undefined {
  return byPage.get(page);
}

/** What the person has set up for the next task in one Assistant panel. */
export interface Composer {
  choices: RunChoices;
  /** Counts the requests to put the keyboard in the field; the footer focuses it when this changes. */
  focus: number;
}

const EMPTY: Composer = { choices: DEFAULT_RUN_CHOICES, focus: 0 };
let composers: Readonly<Record<string, Composer>> = {};
const listeners = new Set<() => void>();

function set(assistantId: string, change: (was: Composer) => Composer): void {
  composers = { ...composers, [assistantId]: change(composers[assistantId] ?? EMPTY) };
  for (const l of [...listeners]) l();
}

export function setComposerChoices(assistantId: string, choices: RunChoices): void {
  set(assistantId, (was) => ({ ...was, choices }));
}

/** Asks Assistant panel `assistantId` to put the keyboard in its field. */
export function focusComposer(assistantId: string): void {
  set(assistantId, (was) => ({ ...was, focus: was.focus + 1 }));
}

export function useComposer(assistantId: string): Composer {
  const subscribe = (l: () => void) => {
    listeners.add(l);
    return () => listeners.delete(l);
  };
  return useSyncExternalStore(subscribe, () => composers[assistantId] ?? EMPTY, () => EMPTY);
}

/** Forgets every panel and field, so one test's Assistant does not answer for the next. */
export function resetPageAssistantsForTests(): void {
  byPage.clear();
  composers = {};
}
