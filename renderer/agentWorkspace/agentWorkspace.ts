/** Which workspace the Assistant is using: the one holding the page of a run still in flight. */
import * as React from 'react';
import type { WorkspaceColumnHandle } from 'phonux';
import { useActRuns, type ActRun } from '../actRuns.js';

/** The run in flight, if any: the main process runs one goal at a time. */
export function runInFlight(runs: readonly ActRun[]): ActRun | undefined {
  for (let i = runs.length - 1; i >= 0; i--) if (runs[i]!.phase === 'browsing') return runs[i];
  return undefined;
}

/** True while `run` waits for the person to sign in or pass a check on its page: the page is theirs to use until the run resumes. */
export function waitsOnPerson(run: ActRun): boolean {
  return run.wall?.type === 'wall-detected' && run.wall.kind !== 'blocked';
}

/** The id of the workspace in `column` that holds the open panel `panelId`. */
export function workspaceOfPanel(column: WorkspaceColumnHandle, panelId: string): string | undefined {
  return column.workspaces.find((w) => {
    const status = w.panels.get(panelId)?.getState().status;
    return status !== undefined && status !== 'closed';
  })?.id;
}

/** The library gives the column no change event, and a panel can move workspaces mid-run, so the answer is re-read on this interval. */
const POLL_MS = 250;

/** What the guard needs: the run in flight, the workspace it uses, and whether that workspace is the one in view. */
export interface AgentWorkspace {
  run: ActRun;
  workspaceId: string;
  inView: boolean;
}

/** The workspace the Assistant is using in `column`, or null when no run is in flight or its page is not in any workspace. */
export function useAgentWorkspace(column: WorkspaceColumnHandle): AgentWorkspace | null {
  const run = runInFlight(useActRuns());
  const read = React.useCallback(() => {
    const id = run ? workspaceOfPanel(column, run.panelId) : undefined;
    return { id, inView: id !== undefined && column.workspaces[column.current]?.id === id };
  }, [column, run?.panelId]);
  const [now, setNow] = React.useState(read);
  React.useEffect(() => {
    setNow(read());
    if (!run) return;
    const timer = setInterval(() => {
      const next = read();
      setNow((was) => (was.id === next.id && was.inView === next.inView ? was : next));
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [read, run !== undefined]);
  if (!run || now.id === undefined) return null;
  return { run, workspaceId: now.id, inView: now.inView };
}
