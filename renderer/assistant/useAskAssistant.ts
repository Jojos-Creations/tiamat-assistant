import { requestGoal, useActRuns } from '../actRuns.js';
import { runInFlight } from '../agentWorkspace/agentWorkspace.js';
import { useAiAvailable } from '../aiKey.js';

/**
 * What typing a task about web panel `page` does: its Assistant runs it on the page it is at. Undefined while the Assistant
 * cannot run, which is also while another task is running, since the app runs one at a time, and for no page.
 */
export function useAskAssistant(page: string | undefined): ((goal: string) => void) | undefined {
  const available = useAiAvailable();
  const busy = runInFlight(useActRuns()) !== undefined;
  if (!page || !available || busy) return undefined;
  return (goal) => requestGoal(page, goal);
}
