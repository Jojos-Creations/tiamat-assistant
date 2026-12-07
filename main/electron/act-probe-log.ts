/** What `--act` writes about the cards a run raised, pure so a test reads it without an app. */
import type { SiteReceipt } from '../../act/site-step.js';

/** One card in the run's log: the turn it came on, what was asked, where, and how it was answered. */
export interface SiteAskLog extends SiteReceipt {
  turn: number;
}

/** The console line for a card; null when the turn raised none. */
export function describeSiteForLog(site: SiteReceipt | undefined): string | null {
  return site ? `ASKED ${site.kind} ${site.url || '(no address)'} -> ${site.answer}` : null;
}

/** Every card of the run, in order. A bench counts these, so a card that was refused or never shown is still listed with that answer. */
export function siteAsksOf(turns: readonly { turn: number; site?: SiteReceipt }[]): SiteAskLog[] {
  return turns.flatMap((t) => (t.site ? [{ turn: t.turn, ...t.site }] : []));
}
