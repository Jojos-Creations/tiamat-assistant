/**
 * Tells the person when an Assistant task in a space they are not looking at ends, or stops to wait for them: a dot on that space's
 * pill (spaceCues) and a toast with Go to space. A task that waits on the person keeps its toast until they go there or it moves
 * on. Opening the space clears both. Nothing shows for the space in view, or for a task the person stopped.
 */
import * as React from 'react';
import type { WorkspaceColumnHandle } from 'phonux';
import { hideNotice, showNotice } from 'tiamat-renderer-host';
import { homeIndexOf } from 'tiamat-renderer-host';
import { useActRuns, type ActRun } from '../actRuns.js';
import { waitsOnPerson, workspaceOfPanel } from '../agentWorkspace/agentWorkspace.js';
import { clearSpaceCue, setSpaceCue, spaceCues, useAnySpaceCue } from './spaceCues.js';
import { TASK_CUE_STRINGS, taskCueMessage } from './taskCueMessage.js';

/** What was last seen of a run: the space its page was in, and whether it had ended or was waiting on the person. */
interface Seen {
  space: string | undefined;
  ended: boolean;
  needs: boolean;
}

/** The column gives no change event for the space in view, so it is re-read on this interval while a space is marked. */
const POLL_MS = 250;

const noticeKey = (run: ActRun): string => `task-cue-${run.uid}`;

/** The name a pill shows for space `id`: Home for the home space, else its own name. */
function spaceName(column: WorkspaceColumnHandle, id: string): string {
  const all = column.workspaces;
  const i = all.findIndex((w) => w.id === id);
  if (i < 0) return '';
  return i === homeIndexOf(all) ? 'Home' : all[i]!.name;
}

const spaceInView = (column: WorkspaceColumnHandle): string | undefined => column.workspaces[column.current]?.id;

/** Watches the runs and marks the spaces, for `column`; mounted once, with the column. */
export function useTaskEndCue(column: WorkspaceColumnHandle): void {
  const runs = useActRuns();
  const seen = React.useRef(new Map<number, Seen>());
  /** The toasts showing for each space, so going there takes them down. */
  const toasts = React.useRef(new Map<string, Set<string>>());

  const tell = React.useCallback(
    (run: ActRun, space: string, sticky: boolean): boolean => {
      const name = spaceName(column, space);
      const message = name === '' ? null : taskCueMessage(run, name);
      if (message === null) return false;
      const key = noticeKey(run);
      showNotice({
        key,
        message,
        autoHideMs: sticky ? null : undefined,
        action: {
          label: TASK_CUE_STRINGS.goToSpace,
          run: () => {
            const index = column.workspaces.findIndex((w) => w.id === space);
            if (index >= 0) column.scrollTo(index);
          },
        },
      });
      const keys = toasts.current.get(space) ?? new Set<string>();
      keys.add(key);
      toasts.current.set(space, keys);
      return true;
    },
    [column],
  );

  const untell = React.useCallback((run: ActRun, space: string | undefined): void => {
    const key = noticeKey(run);
    hideNotice(key);
    if (space !== undefined) toasts.current.get(space)?.delete(key);
  }, []);

  React.useEffect(() => {
    const inView = spaceInView(column);
    for (const run of runs) {
      const was = seen.current.get(run.id);
      const ended = run.phase !== 'browsing';
      if (was === undefined && ended) {
        // Ended before this column was watching: nothing new to tell.
        seen.current.set(run.id, { space: undefined, ended, needs: false });
        continue;
      }
      // A page can move spaces, so its space is re-read; once it is closed, the space it was last seen in stands.
      const space = workspaceOfPanel(column, run.panelId) ?? was?.space;
      const needs = !ended && waitsOnPerson(run);
      const away = space !== undefined && space !== inView;
      if (needs && !was?.needs && away && tell(run, space, true)) setSpaceCue(space, 'needs');
      if (!needs && was?.needs) {
        untell(run, space);
        if (space !== undefined) clearSpaceCue(space, 'needs');
      }
      if (ended && !was?.ended && away && tell(run, space, false) && spaceCues().get(space) !== 'needs') setSpaceCue(space, 'done');
      seen.current.set(run.id, { space, ended, needs });
    }
  }, [runs, column, tell, untell]);

  // Opening a marked space clears its mark and its toasts.
  const marked = useAnySpaceCue();
  React.useEffect(() => {
    if (!marked) return;
    const clearInView = (): void => {
      // A space removed from the column can never be opened, so its mark goes with it.
      for (const gone of [...spaceCues().keys()].filter((id) => !column.workspaces.some((w) => w.id === id))) clearSpaceCue(gone);
      const id = spaceInView(column);
      if (id === undefined || !spaceCues().has(id)) return;
      clearSpaceCue(id);
      for (const key of toasts.current.get(id) ?? []) hideNotice(key);
      toasts.current.delete(id);
    };
    clearInView();
    const timer = setInterval(clearInView, POLL_MS);
    return () => clearInterval(timer);
  }, [marked, column]);
}
