/**
 * The reward ad's roll (POST /v1/reward-roll): the allowance server rolls the die and adds that many free adventures.
 * No Electron import, so tests run it in Node.
 */

import { signedRequest, type SignedRequestOptions } from './allowance-client.js';

const REFUSALS: Readonly<Record<string, string>> = {
  rewards_off: 'The reward is not on offer right now.',
  ads_off: 'Rewards come with ads, and yours are off.',
  roll_not_yet: 'You already rolled this month.',
  sign_in_required: 'Sign in first, then roll.',
  signed_out: 'Sign in again, then roll.',
};

export interface RewardRoll {
  /** What the die showed: the free adventures it added, 1 to 6. */
  rolled: number;
  adventuresLeft: number;
}

/** Rolls the reward ad's die on the server; throws a sentence a person can read when the server says no. */
export async function rollReward(opts: SignedRequestOptions & { sessionToken: string }): Promise<RewardRoll> {
  const { status, json } = await signedRequest(opts, 'POST', '/v1/reward-roll', {}, 15_000);
  const rolled = json.rolled;
  if (status === 200 && Number.isInteger(rolled) && (rolled as number) >= 1 && (rolled as number) <= 6) {
    return { rolled: rolled as number, adventuresLeft: typeof json.adventuresLeft === 'number' ? json.adventuresLeft : 0 };
  }
  const reason = typeof json.error === 'string' ? json.error : '';
  throw new Error(REFUSALS[reason] ?? `The roll did not go through (${status}). Try again later.`);
}
