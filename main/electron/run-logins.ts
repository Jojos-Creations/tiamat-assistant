import type { WebContents } from 'electron';
import { loginAddresses } from '../../act/run-logins.js';
import type { RunStart } from '../../act/site-boundary.js';
import type { RunDeps } from './act-run-types.js';

/**
 * Copies the person's logins for the sites this run is named on (its start site and the sites its goal names) into the
 * run's session, before its first page loads. Any other site arrives signed out until the person asks for its logins.
 */
export async function copyStartLogins(d: Pick<RunDeps, 'useLogins'>, target: WebContents, start: RunStart): Promise<void> {
  if (!d.useLogins) return;
  for (const address of loginAddresses(start)) await d.useLogins(target, address, start.guarded).catch(() => undefined);
}
