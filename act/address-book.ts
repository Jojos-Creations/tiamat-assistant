/** The addresses and sites one acting run has been shown and allowed, kept by the loop. */
import type { ApplyResult } from './apply.js';
import {
  checkAddresses,
  noteVisited,
  startRunAddresses,
  type AddressRun,
  type FenceTags,
  type RunAddresses,
} from './address-provenance.js';
import { noteAllowed, noteGone, noteRead, noteTyped, startRunSites, type MoveVerdict, type RunSites, type RunStart } from './site-boundary.js';
import type { ActionDigest, AgentAction } from './types.js';

/** A run's sites and addresses, kept by the loop: it tells the book what it read and asks it about each action. */
export class AddressBook {
  private sites: RunSites;
  private addresses: RunAddresses;

  constructor(start: RunStart) {
    this.sites = startRunSites(start);
    this.addresses = startRunAddresses(start.startUrl, start.goal);
  }

  /** The page was read (a page the run is on, or one the person ticked): its text reached the model, and its links are known from now on. */
  sawPage(digest: Pick<ActionDigest, 'url' | 'excerpt' | 'elements'>, links: readonly string[] = []): void {
    this.sites = noteRead(this.sites, digest.url);
    this.addresses = noteVisited(this.addresses, digest, links);
  }

  /** The run's sites with the values typed so far, read from the run's `history`. */
  sitesWith(history: readonly AgentAction[]): RunSites {
    return history.reduce((s, a) => (a.type === 'fill' && a.value ? noteTyped(s, a.value.replace(/\n+$/, '')) : s), this.sites);
  }

  /** The check for actions proposed on `currentUrl`. Values typed so far are read from the run's `history`. */
  checker(currentUrl: string, history: readonly AgentAction[], tags?: FenceTags): (action: AgentAction) => ApplyResult | null {
    const run: AddressRun = { sites: this.sitesWith(history), addresses: this.addresses, currentUrl, ...(tags ? { tags } : {}) };
    return (action) => checkAddresses(action, run);
  }

  /** The person said yes to opening `url`: it may be opened once. */
  allow(url: string): void {
    this.sites = noteAllowed(this.sites, url);
  }

  /** A move to `url` was judged `verdict` and is going ahead: a yes is spent, a first result joins the named sites. */
  gone(url: string, verdict: MoveVerdict): void {
    this.sites = noteGone(this.sites, url, verdict);
  }
}
