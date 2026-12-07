/**
 * The person's own daily limit on credit spending (POST /v1/daily-limit), kept by the allowance server so it holds on
 * every device of the account. No Electron import, so tests run it in Node.
 */

import { signedRequest, type SignedRequestOptions } from './allowance-client.js';

const REFUSALS: Readonly<Record<string, string>> = {
  bad_daily_limit: 'Choose a daily limit from the list.',
  sign_in_required: 'Sign in first, then set a daily limit.',
  signed_out: 'Sign in again, then set a daily limit.',
};

/** The most a person may set as their own daily limit, in credits; the server refuses more. */
export const MAX_DAILY_LIMIT_CREDITS = 50_000;

/** Sets the person's own daily limit on credit spending (0: none); throws a sentence a person can read when the server says no. */
export async function setDailyLimit(opts: SignedRequestOptions & { sessionToken: string }, credits: number): Promise<void> {
  const { status, json } = await signedRequest(opts, 'POST', '/v1/daily-limit', { credits }, 15_000);
  if (status === 200) return;
  const reason = typeof json.error === 'string' ? json.error : '';
  throw new Error(REFUSALS[reason] ?? `The daily limit could not be saved (${status}). Try again later.`);
}
