/**
 * Invites: the account's own invite code from GET /v1/account while invites are on, and what entering a friend's code
 * in the code field says. No Electron import, so tests run it in Node.
 */

/** The account's invite: its code, the free adventures each side gets, and how many rewards it earned this year of the cap. */
export interface ReferralInvite {
  code: string;
  runs: number;
  afterAdventures: number;
  thisYear: number;
  yearCap: number;
}

export const REFERRAL_REFUSALS: Readonly<Record<string, string>> = {
  own_code: "That's your own invite code. Give it to a friend instead.",
  referral_used: 'This account has already used a friend’s invite code.',
  referral_not_new: 'Invite codes are for new accounts, in their first two weeks.',
};

const whole = (v: unknown) => (Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : undefined);

/** The invite in an account answer, or nothing when invites are off or the answer is malformed. */
export function referralOf(json: Record<string, unknown>): { referral?: ReferralInvite } {
  const r = json.referral as Record<string, unknown> | undefined;
  const [runs, afterAdventures, thisYear, yearCap] = [r?.runs, r?.afterAdventures, r?.thisYear, r?.yearCap].map(whole);
  if (typeof r?.code !== 'string' || !runs || afterAdventures === undefined || thisYear === undefined || !yearCap) return {};
  return { referral: { code: r.code, runs, afterAdventures, thisYear, yearCap } };
}

/** What entering a friend's code did, in one sentence. */
export function referralMessage(r: Record<string, unknown>): string {
  const runs = whole(r.runs) ?? 0;
  const after = whole(r.afterAdventures) ?? 0;
  return `Invite code applied. Finish ${after} adventure${after === 1 ? '' : 's'} and you and your friend each get ${runs} free adventure${runs === 1 ? '' : 's'}.`;
}
