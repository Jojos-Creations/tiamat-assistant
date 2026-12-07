/** The one code field in Settings (POST /v1/codes): alpha invites, friends' invite codes and promos. A wrong code and a used alpha invite get the same answer. */
import { signedRequest, type SignedRequestOptions } from './allowance-client.js';
import { type ReferralInvite, REFERRAL_REFUSALS, referralMessage, referralOf } from './allowance-referral.js';
import { ALPHA_INVITE_REFUSALS, type AlphaInvite, alphaInviteOf } from './allowance-alpha-invite.js';

/** What a person reads for each refusal the server can give. */
const REFUSALS: Readonly<Record<string, string>> = {
  bad_code: "That code didn't work. Check it and try again.",
  bad_invite: "That code didn't work. Check it and try again.",
  promo_used: 'This account has already used that code.',
  too_many_invite_tries: 'Too many codes were tried on this account today. Try again tomorrow.',
  no_alpha: 'The alpha is not running right now, so invite codes are not being accepted.',
  sign_in_required: 'Sign in first, then enter your code.',
  signed_out: 'Sign in again, then enter your code.',
};

const ALPHA_JOINED = "You're in the alpha. Adventures don't use up your free count while it runs.";

/** What a redeemed promo gave, in one sentence. */
export function promoMessage(promo: Record<string, unknown>): string {
  const parts: string[] = [];
  if (typeof promo.adventures === 'number') parts.push(`${promo.adventures} free adventure${promo.adventures === 1 ? '' : 's'} added`);
  if (typeof promo.dailyCapUsd === 'number' && typeof promo.capEnds === 'string') {
    const last = new Date(Date.parse(promo.capEnds) - 1).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
    parts.push(`more use each day through ${last}`);
  }
  if (promo.alphaModels === true) parts.push('you can pick Sonnet or Opus in Settings for your alpha adventures');
  return parts.length > 0 ? `Code applied: ${parts.join('; ')}.` : 'Code applied.';
}

/** Redeems a code; resolves with what it did, as a sentence, or throws a sentence a person can read. */
export async function redeemCode(opts: SignedRequestOptions & { sessionToken: string }, code: string): Promise<string> {
  const { status, json } = await signedRequest(opts, 'POST', '/v1/codes', { code: code.trim() }, 15_000);
  if (status === 200 && json.alpha === true) return json.referral && typeof json.referral === 'object' ? `${ALPHA_JOINED} ${referralMessage(json.referral as Record<string, unknown>)}` : ALPHA_JOINED;
  if (status === 200 && json.promo && typeof json.promo === 'object') return promoMessage(json.promo as Record<string, unknown>);
  if (status === 200 && json.referral && typeof json.referral === 'object') return referralMessage(json.referral as Record<string, unknown>);
  const reason = typeof json.error === 'string' ? json.error : '';
  throw new Error(REFUSALS[reason] ?? REFERRAL_REFUSALS[reason] ?? ALPHA_INVITE_REFUSALS[reason] ?? `The code could not be checked (${status}). Try again later.`);
}

/** The alpha's model choice (open, or how many finished alpha runs open it), and the account's invite while invites are on. */
export interface AlphaModels {
  strongModels?: boolean; referral?: ReferralInvite; alphaInvite?: AlphaInvite;
  alphaRunsDone?: number;
  strongAfterRuns?: number;
}

export function alphaModelsOf(json: Record<string, unknown>): AlphaModels {
  const n = (v: unknown) => (Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : undefined);
  const [done, after] = [n(json.alphaRunsDone), n(json.strongAfterRuns)];
  return { ...referralOf(json), ...alphaInviteOf(json), ...(json.strongModels === true ? { strongModels: true } : {}), ...(done !== undefined && after ? { alphaRunsDone: done, strongAfterRuns: after } : {}) };
}
