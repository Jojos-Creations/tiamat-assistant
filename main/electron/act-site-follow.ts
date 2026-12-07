/** What the site gate decides about the person's panel and the driver following each other. */
import type { WebContents } from 'electron';
import { judgeMove, normalizeUrl, type RunSites } from '../../act/site-boundary.js';
import type { Where } from './act-nav-hooks.js';
import type { FollowGate } from './follow-gate.js';

/**
 * Only a driver page the run accepted reaches the panel. A move in the panel is loaded into the driver only once it is
 * judged: the app's own controls name a site of the person's choosing, the page's own moves are judged like the
 * driver's, and any other site waits for the person.
 */
export function followGateOf(w: Where, sites: () => RunSites, choose: (url: string) => void): FollowGate {
  return {
    mayShow: (url) => w.at !== null && normalizeUrl(url) === normalizeUrl(w.at),
    panelMoved: (url, byApp) => {
      if (byApp) {
        choose(url);
        w.expected = { from: w.at, to: url };
        return true;
      }
      if (judgeMove(sites(), { from: w.at, to: url }).kind === 'go') return true;
      w.panel ??= url;
      return false;
    },
  };
}

/** Whether the run read a page the person is signed in on or ticked, so that leaving is asked with a press and hold. */
export async function readSensitive(read: readonly string[], ticks: ReadonlySet<string>, target: WebContents, hasLogins?: (target: WebContents, url: string) => Promise<boolean>): Promise<boolean> {
  const hits = await Promise.all(read.map((site) => ticks.has(site) || (hasLogins?.(target, `https://${site}/`).catch(() => false) ?? false)));
  return hits.some(Boolean);
}
