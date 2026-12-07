/** What the Assistant tells a new run about the runs before it. */

import { MAX_RECENT_RUNS, type RecentRun } from '../act/recent-runs.js';
import type { ActRun } from './actRuns.js';

/** The last runs that have ended, as the next run is told them: the Assistant is one helper across panels, as its transcript shows. */
export function recentRunsBefore(all: readonly ActRun[]): RecentRun[] {
  return all
    .filter((r): r is ActRun & { phase: RecentRun['outcome'] } => r.phase !== 'browsing')
    .slice(-MAX_RECENT_RUNS)
    .map((r) => {
      const last = r.receipt.at(-1); const read = [...r.receipt].reverse().find((p) => p.readSites)?.readSites;
      const ending = [...r.receipt].reverse().find((p) => (p.action?.type === 'done' || p.action?.type === 'stuck') && !p.rejected && !p.error);
      return {
        goal: r.goal,
        outcome: r.phase,
        ...(ending?.action?.value ? { answer: ending.action.value } : {}),
        url: last?.digestSummary.url || r.startUrl,
        title: last?.digestSummary.private?.title ?? last?.digestSummary.title ?? '', ...(read ? { read } : {}),
      };
    });
}
