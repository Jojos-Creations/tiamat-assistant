/** The keyboard way to the Assistant of the page a person is on. */
import * as React from 'react';
import type { WorkspaceColumnHandle } from 'phonux';
import { isTextEntry } from 'tiamat-renderer-host';
import { chordLabel } from 'tiamat-renderer-host';
import { matchesChord, type Chord } from 'tiamat-renderer-host';
import { useAiAvailable } from '../aiKey.js';
import { assistantForCurrentPage } from './AssistantButton.js';

/** Option+A, Alt+A off a Mac: the workspace's own chords take the arrows, Enter and Slash, so a letter is free. */
export const ASSISTANT_CHORD: Chord = { code: 'KeyA' };

/** The chord as a person reads it, for the button that does the same. */
export const assistantChordLabel = (): string => chordLabel({ code: 'A' });

/**
 * Opens the Assistant for the current page of the workspace in view, or puts the keyboard in the one already open. A text field
 * keeps the key, since Option+A types a letter on a Mac. A key the run's cover has refused still counts: the cover refuses every
 * key but Tab, and the panel this opens is the one that holds Stop.
 */
export function useAssistantShortcut(column: WorkspaceColumnHandle): void {
  const available = useAiAvailable();
  React.useEffect(() => {
    if (!available) return;
    const onKey = (event: KeyboardEvent): void => {
      if (!matchesChord(event, ASSISTANT_CHORD) || isTextEntry(event.target)) return;
      const workspace = column.workspaces[column.current];
      if (!workspace) return;
      event.preventDefault();
      assistantForCurrentPage(workspace);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [column, available]);
}
