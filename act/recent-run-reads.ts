/** What an earlier run's record says about where it read, and the short form of a run whose answer may not travel. */

import { clip } from './element-lines.js';
import { siteNameIn } from './guarded-site-name.js';
import type { RecentRun } from './recent-runs.js';

const READ_SITES = 12;
const SITE_CHARS = 253;

/** How each way a run ends reads in the text a run is told. */
export const ENDED: Record<RecentRun['outcome'], string> = { done: 'finished', stuck: 'got stuck', stopped: 'was stopped by the user' };

/** The checked, clipped site list of a record, `undefined` when it has none, or `null` when it is not a list of names. */
export function parseRead(raw: unknown): string[] | undefined | null {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw) || !raw.every((site) => typeof site === 'string')) return null;
  return raw.slice(0, READ_SITES).map((site: string) => clip(site, SITE_CHARS));
}

/** `{ read }` for a parsed list, or nothing, to spread into a record. */
export function readField(raw: unknown): { read?: string[] } {
  const read = parseRead(raw);
  return read ? { read } : {};
}

/** Whether everything `run` read came from `startSite`, the only case where its answer and page may go to a run that starts there. */
export function stayedOnSite(run: RecentRun, startSite: string | null): boolean {
  return startSite !== null && run.read !== undefined && run.read.every((site) => site === startSite);
}

/** A run that read elsewhere as the next run is told it: its goal is above this, and here only how it ended and on which site. */
export function notRepeated(run: RecentRun, guarded?: ReadonlySet<string>): string {
  const site = siteNameIn(run.url, guarded);
  return `It ${ENDED[run.outcome]}${site ? ` on ${clip(site, SITE_CHARS)}` : ''} (not repeated here).`;
}
