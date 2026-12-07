import { useContext, useEffect } from 'react';
import { AppColumnContext } from 'tiamat-renderer-host';
import type { ActRun } from '../actRuns.js';

/** Opens each of `run`'s pinned pages in its own workspace once it ends, when the Assistant was asked to (spreadPins.ts). */
export function useSpreadWhenDone(run: ActRun | undefined): void {
  const column = useContext(AppColumnContext);
  useEffect(() => {
    if (!run?.spread || run.phase === 'browsing' || !column) return;
    // Loaded here: it reaches the workspace modules, which import the panel templates and so the web panel that calls this.
    void import('./spreadPins.js')
      .then(({ spreadPinsWhenDone }) => spreadPinsWhenDone(column, run))
      .catch((err: unknown) => console.warn('[spread] could not open the pinned pages in workspaces', err));
  }, [run, column]);
}
