/** The ask after a Tiamat sign-in on a computer that already holds this add-on's own sign-in: what it says for the balance held. */
import type { LinkAskBalance, LinkAskWords } from 'tiamat-renderer-host';

/** The held balance in words, such as "12 free adventures, $4.00 of credits and ads off until Dec 16". */
export function linkAskWhat(ask: LinkAskBalance, now = Date.now()): string {
  const parts: string[] = [];
  if (ask.freeUsesLeft !== null) parts.push(ask.freeUsesLeft === 1 ? '1 free adventure' : `${ask.freeUsesLeft} free adventures`);
  if (ask.credits > 0) parts.push(`$${(ask.credits / 100).toFixed(2)} of credits`);
  const until = ask.adsOffUntil ? Date.parse(ask.adsOffUntil) : Number.NaN;
  if (until > now) parts.push(`ads off until ${new Date(until).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`);
  if (parts.length === 0) return 'its free adventures';
  return parts.length === 1 ? (parts[0] as string) : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
}

export function linkAskWords(ask: LinkAskBalance): LinkAskWords {
  return {
    title: 'Keep your free adventures with this Tiamat account?',
    question: `This computer is already signed in to free adventures, with ${linkAskWhat(ask)}. Keep them with the Tiamat account you just signed in to?`,
    note: 'If someone else signed in to them on this computer, choose Not mine. They stay with the sign-in they came from, and your account starts with its own.',
  };
}
