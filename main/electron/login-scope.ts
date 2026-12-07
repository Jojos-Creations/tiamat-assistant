/** Which cookies of the person's session a run may be given for `url`, under the guard the run started with. */
import { siteOf } from '../../act/site-boundary.js';
import { guardedDomainOf } from '../../act/site-guard.js';
import { hostOfSite } from './run-cookies.js';

/** The host whose cookies are copied, and whether only that exact host gets them (a host of a guarded domain), or null for an address with no site. */
export function loginScope(url: string, guarded?: ReadonlySet<string>): { host: string; exact: boolean } | null {
  const site = siteOf(url, 'registrable', guarded);
  if (site === null) return null;
  return guardedDomainOf(url, guarded ?? new Set()) !== null ? { host: new URL(url).hostname, exact: true } : { host: hostOfSite(site), exact: false };
}
