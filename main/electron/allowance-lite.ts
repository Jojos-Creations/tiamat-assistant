/**
 * Lite bought from credits: a month of unlimited Haiku paid from the account's bought credits (POST /v1/lite), which
 * costs no Paddle fee, with monthly renewal the person turns on or off. Bonus credits never pay for it.
 */

import { signedRequest, type SignedRequestOptions } from './allowance-client.js';
import { type BuyItem, checkoutUrl } from './allowance-credits.js';

export type LiteItem = 'lite' | 'lite-renew-on' | 'lite-renew-off';
export const isLiteItem = (item: unknown): item is LiteItem => item === 'lite' || item === 'lite-renew-on' || item === 'lite-renew-off';

const REFUSALS: Readonly<Record<string, string>> = {
  paid_tokens_used: "You don't have enough bought credits for a month. Bonus credits can't pay for Lite.",
  not_selling: 'Lite is not sold for credits right now.',
  sign_in_required: 'Sign in first, then buy Lite.',
  signed_out: 'Sign in again, then buy Lite.',
};

/** Buys a Lite month, or turns renewal on or off; throws a sentence a person can read when the server says no. */
export async function liteFromCredits(opts: SignedRequestOptions & { sessionToken: string }, item: LiteItem): Promise<void> {
  const body = item === 'lite' ? { buy: true } : { autoRenew: item === 'lite-renew-on' };
  const { status, json } = await signedRequest(opts, 'POST', '/v1/lite', body, 15_000);
  if (status === 200) return;
  const reason = typeof json.error === 'string' ? json.error : '';
  throw new Error(REFUSALS[reason] ?? `Lite could not be bought (${status}). Try again later.`);
}

/** Buys `item`: Lite from credits here, a pack or a plan through the checkout, which `open` shows in the browser, or a plan level change. */
export async function buyItem(
  opts: SignedRequestOptions & { sessionToken: string },
  item: BuyItem | LiteItem,
  quantity: number,
  open: (url: string) => Promise<void>,
): Promise<void> {
  if (isLiteItem(item)) return liteFromCredits(opts, item);
  const url = await checkoutUrl(opts, item, quantity); if (url) await open(url);
}
