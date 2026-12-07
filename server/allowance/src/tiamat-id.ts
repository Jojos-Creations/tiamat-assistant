/**
 * Checks a Tiamat account ID token with jose against the account server's published keys: RS256, `iss`, `aud`,
 * expiry and the nonce. keepwell's verifyIdToken does the same, but it is exported only beside Node's fs and http.
 */

import { errors, importJWK, type JWTPayload, jwtVerify } from 'jose';
import { b64url } from './auth.js';

/** The account server's clock may run a little apart from this one. */
const LEEWAY_S = 60;
const KEYS_FRESH_MS = 60 * 60_000;
/** A token naming a key not yet seen fetches the keys again, but a stream of made-up key ids fetches at most this often. */
const KEYS_RETRY_MS = 60_000;

type Obj = Readonly<Record<string, unknown>>;
interface Jwk {
  kid: string;
  kty?: unknown;
  n?: unknown;
  e?: unknown;
}

/** Why a token was refused; `unavailable` means the keys could not be read, so nothing was decided about the token. */
export class TiamatTokenError extends Error {
  constructor(readonly reason: 'unavailable' | 'refused', why: string) {
    super(why);
  }
}

const refused = (why: string) => new TiamatTokenError('refused', why);

const keySets = new Map<string, { keys: Map<string, Jwk>; readAt: number }>();

/** Forgets the keys read so far; for tests, which serve different keys under one origin. */
export function forgetTiamatKeys(): void {
  keySets.clear();
}

async function readKeys(origin: string, fetchFn: typeof fetch): Promise<Map<string, Jwk>> {
  let res: Response;
  try {
    res = await fetchFn(`${origin}/.well-known/jwks.json`, { signal: AbortSignal.timeout(10_000) });
  } catch (e) {
    throw new TiamatTokenError('unavailable', `keys unreachable: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!res.ok) throw new TiamatTokenError('unavailable', `keys answered ${res.status}`);
  const body = (await res.json().catch(() => null)) as { keys?: unknown } | null;
  if (!Array.isArray(body?.keys) || body.keys.length === 0) throw new TiamatTokenError('unavailable', 'no signing keys published');
  const keys = new Map<string, Jwk>();
  for (const k of body.keys as unknown[]) if (typeof k === 'object' && k !== null && typeof (k as Jwk).kid === 'string') keys.set((k as Jwk).kid, k as Jwk);
  return keys;
}

async function keyFor(origin: string, kid: string, now: number, fetchFn: typeof fetch): Promise<Jwk | undefined> {
  const set = keySets.get(origin);
  const age = set ? now - set.readAt : Infinity;
  const known = set?.keys.get(kid);
  if (set && age >= 0 && (known ? age < KEYS_FRESH_MS : age < KEYS_RETRY_MS)) return known;
  const keys = await readKeys(origin, fetchFn);
  keySets.set(origin, { keys, readAt: now });
  return keys.get(kid);
}

export interface TiamatCheck {
  origin: string;
  clientId: string;
  /** The nonce the token must carry. */
  nonce: string;
  now: number;
  fetchFn?: typeof fetch;
}

/** The refusal reason for an error jose threw while checking a token. */
function whyRefused(e: unknown): string {
  if (e instanceof errors.JWTExpired) return e.claim === 'exp' ? 'expired' : 'not valid yet';
  if (e instanceof errors.JWTClaimValidationFailed) {
    if (e.claim === 'iss') return 'wrong issuer';
    if (e.claim === 'aud') return 'issued to another app';
    if (e.claim === 'sub') return 'names no one';
    if (e.claim === 'nbf' || e.claim === 'iat') return 'not valid yet';
    return e.claim === 'exp' ? 'expired' : 'bad claims';
  }
  if (e instanceof errors.JOSEAlgNotAllowed) return 'unexpected signing algorithm';
  if (e instanceof errors.JWSSignatureVerificationFailed) return 'bad signature';
  return 'not a signed token';
}

/** The token's subject and expiry (epoch seconds) when the account server signed it for this app; throws TiamatTokenError otherwise. */
export async function verifyTiamatIdToken(token: string, check: TiamatCheck): Promise<{ sub: string; exp: number }> {
  let claims: JWTPayload;
  try {
    ({ payload: claims } = await jwtVerify(
      token,
      async (header) => {
        if (header.alg !== 'RS256') throw refused('unexpected signing algorithm');
        if (typeof header.kid !== 'string' || header.kid === '') throw refused('no signing key named');
        const key = await keyFor(check.origin, header.kid, check.now, check.fetchFn ?? fetch);
        if (!key || key.kty !== 'RSA' || typeof key.n !== 'string' || typeof key.e !== 'string') throw refused('unknown signing key');
        return importJWK({ kty: 'RSA', n: key.n, e: key.e }, 'RS256').catch(() => {
          throw refused('unknown signing key');
        });
      },
      {
        algorithms: ['RS256'],
        issuer: check.origin,
        audience: check.clientId,
        requiredClaims: ['exp', 'sub'],
        clockTolerance: LEEWAY_S,
        currentDate: new Date(check.now),
      },
    ));
  } catch (e) {
    if (e instanceof TiamatTokenError) throw e;
    throw refused(whyRefused(e));
  }
  const audiences = typeof claims.aud === 'string' ? [claims.aud] : (claims.aud ?? []);
  if ((claims.azp !== undefined || audiences.length > 1) && claims.azp !== check.clientId) throw refused('issued to another app');
  // jose checks a future `iat` only alongside a maximum age, which these tokens do not carry.
  if (typeof claims.iat === 'number' && check.now / 1000 < claims.iat - LEEWAY_S) throw refused('not valid yet');
  if (claims.nonce !== check.nonce) throw refused('wrong nonce');
  if (typeof claims.sub !== 'string' || claims.sub === '') throw refused('names no one');
  if (typeof claims.exp !== 'number') throw refused('expired');
  return { sub: claims.sub, exp: claims.exp };
}

/** The nonce a Tiamat sign-in for `deviceKey` starts with: tied to that key and to a one-use challenge, so a token answers one device's one request. */
export async function tiamatNonce(deviceKey: string, challenge: string): Promise<string> {
  return b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`tiamat-allowance\n${deviceKey}\n${challenge}`)));
}
