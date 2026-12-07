/**
 * Who is asking. A session token names an account and the one device key it was issued to; every request is also
 * signed by that device's private key, so a copied token is useless without the key in that machine's keychain.
 */

const enc = new TextEncoder();
/** How far a request's signed time may be from the server's clock. */
export const MAX_SKEW_MS = 120_000;

export function b64url(bytes: ArrayBuffer | Uint8Array): string {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (const c of u) s += String.fromCharCode(c);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromB64url(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function hmacBytes(secret: string, data: string): Promise<ArrayBuffer> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return crypto.subtle.sign('HMAC', key, enc.encode(data));
}

const hmac = async (secret: string, data: string) => b64url(await hmacBytes(secret, data));

/** HMAC-SHA-256 as lower-case hex: a name for `data` that only a holder of `secret` can compute. */
export async function hmacHex(secret: string, data: string): Promise<string> {
  return [...new Uint8Array(await hmacBytes(secret, data))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function sha256Hex(data: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** What the device signs: method, path, time, a one-use nonce and a hash of the body. */
export function signingString(method: string, path: string, time: string, nonce: string, bodyHash: string): string {
  return `${method.toUpperCase()} ${path}\n${time}\n${nonce}\n${bodyHash}`;
}

/** Issued by the sign-in routes once an account is verified; `deviceKey` is the raw Ed25519 public key, base64url. */
export async function mintSession(secret: string, accountId: string, deviceKey: string, ttlSeconds: number, now = Date.now()): Promise<string> {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(accountId)) throw new Error('bad account id');
  const payload = `v1.${accountId}.${deviceKey}.${Math.floor(now / 1000) + ttlSeconds}`;
  return `${payload}.${await hmac(secret, payload)}`;
}

/** Equal without leaking, through timing, how far two strings agree. */
export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export interface Caller {
  accountId: string;
  deviceKey: string;
  /** Spent by the account's ledger, so a captured request cannot be replayed inside the clock window. */
  nonce: string;
}

/** The request's nonce when it is signed by `deviceKey` inside the clock window, else null. */
export async function verifySigned(request: Request, body: Uint8Array<ArrayBuffer>, deviceKey: string, now = Date.now()): Promise<string | null> {
  const time = request.headers.get('x-sb-time') ?? '';
  const sig = request.headers.get('x-sb-signature') ?? '';
  const nonce = request.headers.get('x-sb-nonce') ?? '';
  if (!time || !sig || !/^[A-Za-z0-9_-]{16,64}$/.test(nonce)) return null;
  const t = Number(time);
  if (!Number.isFinite(t) || Math.abs(now - t) > MAX_SKEW_MS) return null;
  try {
    const key = await crypto.subtle.importKey('raw', fromB64url(deviceKey), { name: 'Ed25519' }, false, ['verify']);
    const path = new URL(request.url).pathname;
    const ok = await crypto.subtle.verify(
      { name: 'Ed25519' },
      key,
      fromB64url(sig),
      enc.encode(signingString(request.method, path, time, nonce, await sha256Hex(body))),
    );
    return ok ? nonce : null;
  } catch {
    return null;
  }
}

/** The account and device key a request's bearer token names, when this server minted it and it has not expired. */
export async function readSession(request: Request, secret: string, now = Date.now()): Promise<{ accountId: string; deviceKey: string } | null> {
  const auth = request.headers.get('authorization') ?? '';
  if (!auth.startsWith('Bearer ')) return null;
  const parts = auth.slice(7).split('.');
  if (parts.length !== 5 || parts[0] !== 'v1') return null;
  const [, accountId, deviceKey, exp, mac] = parts as [string, string, string, string, string];
  if (!constantTimeEqual(mac, await hmac(secret, parts.slice(0, 4).join('.')))) return null;
  if (!(Number(exp) * 1000 > now)) return null;
  return { accountId, deviceKey };
}

/** The verified caller, or null for any missing, expired, forged or unsigned request. */
export async function authenticate(request: Request, body: Uint8Array<ArrayBuffer>, secret: string, now = Date.now()): Promise<Caller | null> {
  const session = await readSession(request, secret, now);
  if (!session) return null;
  const nonce = await verifySigned(request, body, session.deviceKey, now);
  return nonce ? { ...session, nonce } : null;
}
