import { isPinned, togglePin, type ActRun } from '../actRuns.js';

/** Whether the page a run is on is kept for its digest, and the toggle that keeps or lets it go. */
export function pinState(key: string, run: ActRun | undefined, running: boolean, headerUrl: string | null, panelTitle: string | undefined) {
  const pinned = running && isPinned(run, headerUrl);
  const pinTitle = run?.receipt.at(-1)?.digestSummary.title || panelTitle || headerUrl || '';
  const toggleThisPin = () => {
    if (headerUrl) togglePin(key, { url: headerUrl, title: pinTitle });
  };
  return { pinned, toggleThisPin };
}
