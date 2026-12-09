/**
 * Checks a Tiamat account ID token with keepwell's `verifyIdToken` from its Worker-safe `/verify` entry, which reads
 * the account server's published keys and checks RS256, issuer, audience, expiry and the nonce.
 */

import { SyncError, verifyIdToken } from '@jojos-creations/keepwell/verify';
import { b64url } from './auth.js';

/** Why a token was refused; `unavailable` means the keys could not be read, so nothing was decided about the token. */
export class TiamatTokenError extends Error {
  constructor(readonly reason: 'unavailable' | 'refused', why: string) {
    super(why);
  }
}

const KEYS_TIMEOUT_MS = 10_000;

/** keepwell keeps the keys it read per fetch function, so a new function forgets them. */
const freshFetch = (): typeof fetch => (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(KEYS_TIMEOUT_MS) });
let keysFetch = freshFetch();

/** Forgets the keys read so far; for tests, which serve different keys under one origin. */
export function forgetTiamatKeys(): void {
  keysFetch = freshFetch();
}

export interface TiamatCheck {
  origin: string;
  clientId: string;
  /** The nonce the token must carry. */
  nonce: string;
  now: number;
  fetchFn?: typeof fetch;
}

/** The token's subject and expiry (epoch seconds) when the account server signed it for this app; throws TiamatTokenError otherwise. */
export async function verifyTiamatIdToken(token: string, check: TiamatCheck): Promise<{ sub: string; exp: number }> {
  let who: Awaited<ReturnType<typeof verifyIdToken>>;
  try {
    who = await verifyIdToken(token, { provider: 'tiamat', origin: check.origin, clientId: check.clientId, nonce: check.nonce, now: () => check.now, fetch: check.fetchFn ?? keysFetch });
  } catch (e) {
    if (e instanceof SyncError && e.code === 'http') throw new TiamatTokenError('unavailable', e.message);
    throw new TiamatTokenError('refused', e instanceof Error ? e.message : 'not a signed token');
  }
  const exp = who.claims.exp;
  if (typeof exp !== 'number') throw new TiamatTokenError('refused', 'ID token refused: it has expired');
  return { sub: who.subject, exp };
}

/** The nonce a Tiamat sign-in for `deviceKey` starts with: tied to that key and to a one-use challenge, so a token answers one device's one request. */
export async function tiamatNonce(deviceKey: string, challenge: string): Promise<string> {
  return b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`tiamat-allowance\n${deviceKey}\n${challenge}`)));
}
