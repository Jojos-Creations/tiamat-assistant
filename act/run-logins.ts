/** Which sites a run starts signed in on: the site it starts on and the sites the goal names, as one address each. */
import { goalAddresses, siteOf, startRunSites, type RunStart } from './site-boundary.js';

/**
 * One address for each site the run is named on, minus any the person removed. A run that starts on the search engine
 * or nowhere names no start site, so the engine's own cookies are never carried in.
 */
export function loginAddresses(start: RunStart): string[] {
  const named = startRunSites(start).named;
  const bySite = new Map<string, string>();
  for (const address of [...(start.startUrl ? [start.startUrl] : []), ...goalAddresses(start.goal)]) {
    const site = siteOf(address, start.granularity, start.guarded);
    if (site !== null && named.has(site) && !bySite.has(site)) bySite.set(site, address);
  }
  return [...bySite.values()];
}
