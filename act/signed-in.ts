/** Signs that the person reading a page is signed in to it, so its numbers are theirs. Pure. */
import type { ActionDigest } from './types.js';

const SIGN_OUT = /\b(sign|log)[ -]?(out|off)\b/i;

/** Words only a signed-in page has, whatever else it looks like (a loan calculator inside a lender's account area). */
const SIGNED_IN_TEXT: readonly RegExp[] = [
  SIGN_OUT,
  /\bwelcome back\b/i,
  /\b(my|your) account\b/i,
  /\bcurrent balance\b/i,
  /\byour (loan|balance)\b(?! (amount|term|rate|type|size)\b)/i,
  // A greeting that names the person: "Hi Jane", "Welcome, Jane R.", "Good morning Jane".
  /\b(?:[Hh]ello|[Hh]i|[Hh]ey|[Ww]elcome|[Gg]ood (?:[Mm]orning|[Aa]fternoon|[Ee]vening)),?\s+(?!(?:[Tt]o|[Bb]ack|[Aa]ll|[Ee]veryone|[Tt]here|[Ss]ir)\b)[A-Z][a-z]{1,}/,
];

/** A control that opens the person's own menu: "My Account", "Account menu", "Profile", "Hi, Jane". */
const ACCOUNT_CONTROL = /^(?:(?:my|your) )?(?:account|profile)$|\b(?:account|profile|user) menu\b|^(?:hi|hello|welcome),? [A-Z]/i;

/** Whether a page's text or controls show the reader is signed in. */
export function signedInCue(text: string, elements: ActionDigest['elements']): boolean {
  if (SIGNED_IN_TEXT.some((re) => re.test(text))) return true;
  return elements.some((e) => (e.role === 'button' || e.role === 'link' || e.role === 'menuitem') && (SIGN_OUT.test(e.name) || ACCOUNT_CONTROL.test(e.name.trim())));
}
