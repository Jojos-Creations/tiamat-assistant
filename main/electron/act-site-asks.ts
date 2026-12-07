/** What the site gate shows and says: the model's refusals, and the card for one stopped move. */
import { currentSiteOf, OPAQUE, SEARCH, siteOf, type RunSites } from '../../act/site-boundary.js';
import { siteNameIn } from '../../act/guarded-site-name.js';
import { guardOfMove } from '../../act/site-guard.js';
import { showAddress, siteOffers, type SiteAsk, type SiteAskKind } from '../../act/site-step.js';

/** What the model is told when the rules refuse a move outright. */
export const REFUSALS: Record<'typed' | 'local' | 'not-web' | 'search-exit', string> = {
  typed: 'refused: that address carries text you typed, and it leads to another site. Use the site you are on, or a link on the page.',
  local: 'refused: that address is on the local network, which this task did not start on or name.',
  'not-web': 'refused: only web addresses can be opened.',
  'search-exit': 'refused: a search cannot send you on to another site. Use one of the results.',
};

/** Said when a press that sends something could not be read, so there is no address to judge. */
export const UNREAD_PRESS = 'refused: I could not tell where that press sends the page, so I did not press it. Use a link on the page, or the site\'s own search box.';

export const hostOf = (url: string): string => (URL.canParse(url) ? new URL(url).host : '');

export const isWeb = (url: string | undefined): url is string => Boolean(url) && siteOf(url!, 'registrable') !== null;

/** The card for `kind`: the whole address, where the run is, and the sites it has read. `hold` and `logins` come from the gate. */
export function siteAskOf(sites: RunSites, kind: SiteAskKind, from: string, to: string, o: { canRead?: boolean; hold?: boolean; logins?: boolean } = {}): SiteAsk {
  const shown = showAddress(to);
  const here = currentSiteOf(sites, from);
  return {
    ask: 'site',
    kind,
    url: shown.head + shown.query,
    host: hostOf(to),
    site: siteNameIn(to, sites.guarded) ?? hostOf(to),
    current: here === SEARCH ? 'your search' : here === OPAQUE ? 'this page' : (siteNameIn(from, sites.guarded) ?? hostOf(from)),
    ...(kind === 'move' ? guardOfMove(from, to, sites.guarded) : {}),
    read: [...sites.read].filter((s) => s !== SEARCH && s !== OPAQUE),
    ...(o.hold ? { hold: true } : {}),
    offers: siteOffers(kind, o.canRead ?? true, o.logins ?? false),
  };
}
