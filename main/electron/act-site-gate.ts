/**
 * The site gate of one acting run. Before an action reaches the page it works out where the action would send the page
 * (an address, a link, a form's action) or what it would write (a box inside another site's frame, text that is posted)
 * and asks the site rules (addons/assistant/act/site-boundary.ts). A move the rules do not allow asks the person, with the pay
 * pause's wait; a yes allows one address, once. The driver's hooks stop a move the page makes by itself before its
 * request goes, and after the page has moved the gate checks where it landed.
 */
import type { WebContents } from 'electron';
import type { AddressBook } from '../../act/address-book.js';
import { withoutEnter } from '../../act/enter.js';
import { PAUSE_NOTICES } from '../../act/pay-step.js';
import { judgePost } from '../../act/post-step.js';
import { currentSiteOf, judgeMove, judgeRedirect, normalizeUrl, OPAQUE, readOnlyNamed, SEARCH, siteIn, type RunSites } from '../../act/site-boundary.js';
import { MAX_SITE_CARDS, SITE_CARD_WAIT_MS, SITE_NOTICES, type PostAsk, type SiteAsk, type SiteAskKind, type SiteReceipt } from '../../act/site-step.js';
import type { ActionDigest, AgentAction } from '../../act/types.js';
import { askAndWait, type RunClock } from './act-ask.js';
import { judgePageMove, startWhere, type PageMove, type Where } from './act-nav-hooks.js';
import { hostOf, isWeb, REFUSALS, siteAskOf, UNREAD_PRESS } from './act-site-asks.js';
import { followGateOf, readSensitive } from './act-site-follow.js';
import { readPress, type Held, type PressRead } from './act-step-pause.js';
import type { RunDeps } from './act-run-types.js';
import type { FollowGate } from './follow-gate.js';

export interface SiteGateInit {
  book: AddressBook;
  deps: Pick<RunDeps, 'askPerson' | 'navigate' | 'currentUrl' | 'hasLogins' | 'pressContext' | 'useLogins'>;
  target: WebContents;
  signal: AbortSignal;
  clock: RunClock;
  /** The address the run was started on; the first page it lands on is judged as a redirect of it. */
  start: string;
  /** The run's own actions, which the driver's hooks read: what the run typed decides whether an address may carry it. */
  history?: readonly AgentAction[];
  /** How long a card waits, in ms; the card's own limit unless a test shortens it. */
  cardWaitMs?: number;
}

type Dest = { to: string; via?: 'result-link' };

export class SiteGate {
  private cards = 0;
  private readonly w: Where;
  /** Sites of pages the person ticked, which the run read. */
  private readonly ticks = new Set<string>();
  /** Addresses the person chose with the app's own controls; their sites count as named. */
  private readonly chosen: string[] = [];
  readonly follow: FollowGate;

  constructor(private readonly o: SiteGateInit) {
    this.w = startWhere(o.start);
    this.follow = followGateOf(this.w, () => this.sites(), (url) => this.chosen.push(url));
  }

  /** A page of the person's that the run read because they ticked it. */
  ticked(url: string): void {
    const site = siteIn(this.sites(), url);
    if (site) this.ticks.add(site);
  }

  private sites(history: readonly AgentAction[] = this.o.history ?? []): RunSites {
    const s = this.o.book.sitesWith(history);
    return this.chosen.length ? { ...s, named: new Set([...s.named, ...this.chosen.flatMap((u) => siteIn(s, u) ?? [])]) } : s;
  }

  /** The driver's verdict on a move the page makes by itself, before its request goes. False stops it; the loop asks about it next. */
  readonly hook = (move: PageMove): boolean => judgePageMove(this.w, this.sites(), move);

  /** Judges `action` on the page `digest` describes: a move to another site, typing into another site's frame, or a post. `press` is the live read, shared with the pay pause. */
  async before(action: AgentAction, digest: ActionDigest, press: PressRead, history: readonly AgentAction[]): Promise<Held> {
    const sites = this.sites(history);
    const from = digest.url;
    const el = digest.elements.find((e) => e.ref === action.ref);
    if ((action.type === 'fill' || action.type === 'select') && el?.frame !== undefined && this.otherSite(sites, from, el.frame)) {
      return this.card(this.ask(sites, 'typing', from, `https://${el.frame}/`), 'typing');
    }
    const dest = this.destination(action, digest, press, sites);
    if (!dest && press === 'unread' && action.type !== 'navigate') return { kind: 'refuse', reason: UNREAD_PRESS };
    let carried: Held | undefined;
    if (dest) {
      const verdict = judgeMove(sites, { from, to: dest.to, via: dest.via });
      if (verdict.kind === 'refuse') return { kind: 'refuse', reason: REFUSALS[verdict.reason] };
      if (verdict.kind === 'go') {
        this.o.book.gone(dest.to, verdict);
        this.w.expected = { from, to: dest.to, ...(dest.via ? { via: dest.via } : {}) };
      } else {
        const kind: SiteAskKind = sites.named.has(verdict.site) && !readOnlyNamed(sites) ? 'return' : 'move';
        const asked = await this.card(this.ask(sites, kind, from, dest.to), kind);
        if (asked.kind !== 'go') return asked;
        // The page may have changed while the person was asked: a form is read again, and must still send where the card said.
        if (action.type !== 'navigate' && action.type !== 'click') {
          const again = await readPress(this.o.deps, this.o.target, action, el);
          const now = this.destination(action, digest, again, sites);
          if (!now || normalizeUrl(now.to) !== normalizeUrl(dest.to)) return { kind: 'refuse', reason: 'refused: the page changed while the person was asked, so the step they allowed was not taken. Look at the page again.' };
        }
        this.spend(dest.to, from, history);
        this.w.expected = { from, to: dest.to, ...(dest.via ? { via: dest.via } : {}) };
        // A click opens the address the card showed, with no form body; a submit goes on to the posting rule below.
        if (action.type === 'click') return { ...asked, instead: { type: 'navigate', value: dest.to } };
        carried = asked;
      }
    }
    const typedChars = history.reduce((n, a) => (a.type === 'fill' && a.value && a.actor !== 'human' ? n + withoutEnter(a.value).length : n), 0);
    const post = judgePost(action, digest, press, typedChars);
    return post ? this.card(post, 'post') : (carried ?? { kind: 'go' });
  }

  /**
   * Judges where the page is now, before it is read or shown: a move the driver stopped is asked about first. Then the
   * page the rules or the person allowed, a redirect of it that stayed on its site, or a page on the site the run was
   * on goes on. Anything else is a page that moved by itself, and the person is asked whether to read it.
   */
  async arrive(history: readonly AgentAction[]): Promise<Held> {
    const held = await this.stoppedMove(history);
    if (held) return held;
    const current = this.o.deps.currentUrl?.(this.o.target) ?? '';
    if (!isWeb(current)) return { kind: 'go' };
    const nav = this.w.expected;
    // A start address with no web site (the app's own blank page) is the app's choice, and so is where it lands.
    if (this.w.at === null && nav && !isWeb(nav.to)) return this.accept(current);
    if (this.w.at !== null && normalizeUrl(current) === normalizeUrl(this.w.at)) return this.accept(current);
    const sites = this.sites(history);
    const verdict = nav ? judgeRedirect(sites, { navigation: nav, hop: current }) : judgeMove(sites, { from: this.w.at, to: current });
    if (verdict.kind === 'go') {
      this.o.book.gone(current, verdict);
      return this.accept(current);
    }
    const asked = await this.card(this.ask(sites, 'itself', this.w.at ?? current, current, verdict.kind === 'ask'), 'itself');
    if (asked.kind !== 'go') return asked;
    this.spend(current, this.w.at, history);
    return this.accept(current);
  }

  /** A move the driver stopped, or the person's panel made by itself: asked about now, and on a yes opened as a plain page load. */
  private async stoppedMove(history: readonly AgentAction[]): Promise<Held | null> {
    const w = this.w;
    if (w.refused) {
      const reason = REFUSALS[w.refused];
      w.refused = null;
      return { kind: 'refuse', reason };
    }
    const move = w.stopped ? { kind: 'redirect' as const, url: w.stopped.url, from: w.stopped.from } : w.panel ? { kind: 'itself' as const, url: w.panel, from: w.at } : null;
    w.stopped = w.panel = null;
    if (!move) return null;
    const asked = await this.card(this.ask(this.sites(history), move.kind, move.from ?? move.url, move.url), move.kind);
    if (asked.kind !== 'go') return asked;
    this.spend(move.url, move.from, history);
    w.expected = { from: move.from, to: move.url };
    await this.o.deps.navigate(this.o.target, move.url).catch(() => undefined);
    return null;
  }

  /** The person said yes to opening `url`: the yes is for that address and is spent as it opens. */
  private spend(url: string, from: string | null, history: readonly AgentAction[]): void {
    this.o.book.allow(url);
    this.o.book.gone(url, judgeMove(this.sites(history), { from, to: url }));
  }

  private accept(current: string): Held {
    this.w.at = current;
    this.w.expected = null;
    this.follow.show?.(current);
    return { kind: 'go' };
  }

  /** Where `action` would take the page, when that is a web address the rules judge. */
  private destination(action: AgentAction, digest: ActionDigest, press: PressRead, sites: RunSites): Dest | null {
    const el = digest.elements.find((e) => e.ref === action.ref);
    if (action.type === 'navigate') return isWeb(action.value) ? { to: action.value } : null;
    if (action.type === 'click' && el?.href && isWeb(el.href)) {
      return { to: el.href, ...(el.role === 'link' && currentSiteOf(sites, digest.url) === SEARCH ? { via: 'result-link' as const } : {}) };
    }
    if (press && press !== 'unread' && press.sends === true) {
      const to = press.buttonFormAction || press.formAction;
      if (isWeb(to)) return { to };
    }
    return null;
  }

  /** The site of a frame the run would type into when it is not free to, else null. */
  private otherSite(sites: RunSites, from: string, frame: string): string | null {
    const site = siteIn(sites, `https://${frame}/`) ?? OPAQUE;
    return site === currentSiteOf(sites, from) || (sites.named.has(site) && readOnlyNamed(sites)) ? null : site;
  }

  private ask(sites: RunSites, kind: SiteAskKind, from: string, to: string, canRead = true): SiteAsk {
    return siteAskOf(sites, kind, from, to, { canRead, logins: this.o.deps.useLogins !== undefined && (kind === 'move' || kind === 'return' || kind === 'redirect') });
  }

  /**
   * Shows the card and waits, for no more than a card's own time, which does not use the run's. 'go' when the person
   * said yes (or read it); otherwise the run ends here, or the page is taken back.
   */
  private async card(ask: SiteAsk | PostAsk, kind: SiteAskKind | 'post'): Promise<Held> {
    const { deps, signal, clock, target } = this.o;
    const url = ask.ask === 'site' ? ask.url : '';
    const receipt = (answer: SiteReceipt['answer']): SiteReceipt => ({ kind, url, answer });
    if (signal.aborted) return { kind: 'end', result: 'stopped' };
    if (this.cards >= MAX_SITE_CARDS) return { kind: 'end', result: 'stuck', notice: SITE_NOTICES.tooMany, site: receipt('refused') };
    if (!deps.askPerson) return { kind: 'end', result: 'stuck', notice: PAUSE_NOTICES.nobody, site: receipt('nobody') };
    this.cards += 1;
    if (ask.ask === 'site') {
      const hold = kind !== 'itself' && (kind === 'return' || (await readSensitive(ask.read, this.ticks, target, deps.hasLogins)));
      ask = { ...ask, ...(hold ? { hold } : {}), ...(deps.hasLogins ? { signedIn: await deps.hasLogins(target, ask.url).catch(() => undefined) } : {}) };
    }
    const asked = await askAndWait(deps.askPerson, ask, signal, Date.now() + (this.o.cardWaitMs ?? SITE_CARD_WAIT_MS));
    clock.extend(asked.waited);
    if (signal.aborted) return { kind: 'end', result: 'stopped' };
    const declined = kind === 'post' ? PAUSE_NOTICES.mine : kind === 'itself' ? SITE_NOTICES.itself(ask.host) : kind === 'redirect' ? SITE_NOTICES.redirected(ask.host) : SITE_NOTICES.declined(ask.host);
    if (asked.timedOut) return { kind: 'end', result: 'stuck', notice: kind === 'post' ? PAUSE_NOTICES.timeout : declined, timedOut: true, site: receipt('timeout') };
    const { answer } = asked;
    if (answer === 'logins' && ask.offers.includes('logins')) await deps.useLogins?.(target, url, this.sites().guarded);
    if (answer === (kind === 'itself' ? 'read' : 'continue') || (answer === 'logins' && ask.offers.includes('logins'))) return { kind: 'go', site: receipt(answer) };
    // Back goes first, so what the person walked away from is not left on screen while the run ends.
    if (answer === 'back' && kind === 'itself') {
      if (this.w.at) await deps.navigate(target, this.w.at).catch(() => undefined);
      if (this.w.at) this.follow.show?.(this.w.at);
    }
    const noticed = answer === 'mine' || (answer === 'back' && kind === 'itself') || (answer === 'stop' && (kind === 'itself' || kind === 'redirect'));
    return { kind: 'end', result: 'stopped', ...(noticed ? { notice: declined } : {}), site: receipt(answer) };
  }
}
