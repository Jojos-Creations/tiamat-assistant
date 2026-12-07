/**
 * What the person is asked when a run would leave the sites it was given, or post what it typed, and the words of
 * the card and of the notices that end a run there. Pure, so the words are tested without a browser. Every word is
 * the app's: nothing from a page or the model reaches a card except the address and site names the browser parsed.
 */
import type { PauseAnswer } from './pay-step.js';
import { wordGuardStop } from './guard-words.js';
import { showAddress } from './show-address.js';

export { showAddress };

/** How long the card is on screen before its yes can be pressed. The app checks it too, so a click already on its way cannot answer. */
export const ARM_MS = 600;

/** How long a site card waits for the person. Waiting does not use the run's time, so the card has a limit of its own. */
export const SITE_CARD_WAIT_MS = 5 * 60_000;

/** Site cards a run may raise; a page cannot keep asking until the person tires. */
export const MAX_SITE_CARDS = 3;

/** What the run was about to do. `itself` is a page that moved on its own, loaded but not read; `redirect` is a move the driver stopped before its request went. */
export type SiteAskKind = 'move' | 'return' | 'typing' | 'itself' | 'redirect';

/** A move to another site, or typing into a box that belongs to another site, waiting for the person. */
export interface SiteAsk {
  ask: 'site';
  kind: SiteAskKind;
  /** The address the run would open or has landed on, without a user name or password. */
  url: string;
  /** The full host of `url`. */
  host: string;
  /** The registrable name of `url`'s site. */
  site: string;
  /** The site the run is leaving. */
  current: string;
  /** Present when only the person's exact-site guard made this move a card: the guarded domain, and the full host the run is leaving. */
  guard?: { domain: string; from: string };
  /** The sites whose pages the run has read, by name. */
  read: string[];
  /** True when the run's session holds cookies for the site; absent when not known. */
  signedIn?: boolean;
  /** True when the yes is a press and hold: going back to a named site, or leaving after reading a page where the person is signed in or one they ticked. */
  hold?: boolean;
  /** The answers the card offers; any other answer is refused. */
  offers: readonly PauseAnswer[];
}

/** A press that would post text the run typed. */
export interface PostAsk {
  ask: 'post';
  /** Where the form sends what it holds. */
  host: string;
  offers: readonly PauseAnswer[];
}

const YES_OR_NO: readonly PauseAnswer[] = ['continue', 'mine', 'stop'];
const LOOK_OR_LEAVE: readonly PauseAnswer[] = ['read', 'back', 'stop'];
const LEAVE_ONLY: readonly PauseAnswer[] = ['back', 'stop'];
const WITH_LOGINS: readonly PauseAnswer[] = ['continue', 'logins', 'mine', 'stop'];

/** The answers a card of this kind offers; `canRead` is false for a landing no answer may read (a refused move). */
export const siteOffers = (kind: SiteAskKind, canRead = true, logins = false): readonly PauseAnswer[] => (kind === 'itself' ? (canRead ? LOOK_OR_LEAVE : LEAVE_ONLY) : logins ? WITH_LOGINS : YES_OR_NO);
export const postAsk = (host: string): PostAsk => ({ ask: 'post', host, offers: YES_OR_NO });

const joinSites = (sites: readonly string[]): string => sites.join(', ');

export interface SiteWords {
  title: string;
  body: string;
  /** Lines added under the address when they apply, the first of them in the warning colour. */
  lines: string[];
  /** The two hosts of a move the exact-site guard stopped, in full. */
  moves?: { from: string; to: string };
  /** The label of each answer offered, in the order the card shows them. */
  answers: { answer: PauseAnswer; label: string }[];
}

/** The card's words for a site ask. Only periods and commas. */
export function wordSiteAsk(ask: SiteAsk): SiteWords {
  const { host, site, current } = ask;
  const read = joinSites(ask.read);
  const titles: Record<SiteAskKind, string> = { move: `Next stop, ${host}`, return: `Next stop, ${host}`, redirect: `Next stop, ${host}`, typing: `Typing into ${host}`, itself: `The page went to ${host} by itself` };
  const bodies: Record<SiteAskKind, string> = {
    move: `I stopped before leaving ${current}. A page can ask me to go places you did not mean, so I check with you first.`,
    return: `I stopped before going back. This task has read ${read} since it left ${site}.`,
    redirect: `I stopped. ${current} sent me on to another site, and it is not a site you named for this task.`,
    typing: `I stopped. The box is part of ${site}, inside this page, so what I type would go to ${site}.`,
    itself: 'I have not read it yet.',
  };
  const lines: string[] = [];
  if (ask.offers.includes('logins')) lines.push('You are not signed in there.'); else if (ask.signedIn === true) lines.push('You are signed in there. I will see what you see.');
  if (ask.read.length > 0 && ask.kind !== 'itself') lines.push(`This task has read ${read}. What it read could go with me.`);
  if (showAddress(ask.url).long) lines.push('This address is long.');
  const labels: Record<string, string> = {
    continue: ask.kind === 'typing' ? 'Type it' : ask.offers.includes('logins') ? 'Go there signed out' : `Go to ${host}`,
    logins: 'Use my logins there',
    mine: "I'll finish it myself",
    stop: 'Stop the adventure',
    read: 'Read it',
    back: 'Go back',
  };
  const words: SiteWords = { title: titles[ask.kind], body: bodies[ask.kind], lines, answers: ask.offers.flatMap((answer) => (labels[answer] ? [{ answer, label: labels[answer]! }] : [])) };
  return wordGuardStop(ask, words);
}

export { HOLD_MS, needsHold, wordPostAsk } from './site-extras.js';

/** How a run that ends at a site card says so. Each is the `notice` of the run's last event. */
export const SITE_NOTICES = {
  redirected: (host: string): string => `Stopped. The page tried to go to ${host}, and I did not open it.`,
  declined: (host: string): string => `Stopped before opening ${host}. I did not open it.`,
  itself: (host: string): string => `Stopped. The page went to ${host} on its own, and I did not read it.`,
  tooMany: 'Stopped. This task asked to go to new sites three times, so I stopped asking.',
} as const;

const SITE_NOTICE_SHAPES = [/^Stopped\. The page tried to go to \S+, and I did not open it\.$/, /^Stopped before opening \S+\. I did not open it\.$/, /^Stopped\. The page went to \S+ on its own, and I did not read it\.$/];

export function isSiteNotice(notice: string | undefined): boolean {
  return notice !== undefined && (notice === SITE_NOTICES.tooMany || SITE_NOTICE_SHAPES.some((shape) => shape.test(notice)));
}

/** What the run's event records about a card: what was asked, where, and what the person answered. */
export interface SiteReceipt {
  kind: SiteAskKind | 'post';
  url: string;
  answer: PauseAnswer | 'timeout' | 'nobody' | 'refused';
}
