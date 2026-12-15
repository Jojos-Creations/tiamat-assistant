/**
 * Sign-in with a Tiamat account ID token, or Google, Apple or an emailed code for builds that predate it. Every request
 * is signed by the device key the session will be bound to, and the account is whatever the provider (or the inbox)
 * proves, never what the app claims.
 */

import { decodeJwt, importPKCS8, SignJWT } from 'jose';
import { b64url, mintSession, MAX_SKEW_MS, readSession, sha256Hex, verifySigned } from './auth.js';
import type { BudgetOp, BudgetReply } from './budget.js';
import type { DeviceOp, DeviceReply } from './devices.js';
import { isThrowawayDomain } from './disposable.js';
import type { DurableObjectNamespace, Env } from './env.js';
import type { LedgerOp, LedgerReply } from './ledger.js';
import type { PendingOp, PendingReply } from './pending.js';
import { addressBucket } from './ip.js';
import { checkTurnstile } from './turnstile.js';
import { TiamatTokenError, tiamatNonce, verifyTiamatIdToken } from './tiamat-id.js';
import { randomBelow } from './random.js';

export const SESSION_TTL_SECONDS = 90 * 24 * 3600;
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];
const APPLE_AUTH_URL = 'https://appleid.apple.com/auth/authorize';
const APPLE_TOKEN_URL = 'https://appleid.apple.com/auth/token';
const APPLE_ISSUER = 'https://appleid.apple.com';
const RESEND_URL = 'https://api.resend.com/emails';
/** An Apple sign-in must finish within this, and its hand-back ticket is good for a short while after. */
const APPLE_FLOW_TTL_MS = 10 * 60_000;
const APPLE_TICKET_TTL_MS = 2 * 60_000;

const enc = new TextEncoder();
const DEVICE_KEY = /^[A-Za-z0-9_-]{43}$/;
/** Apple's state and ticket: 24 random bytes, base64url. */
const STATE = /^[A-Za-z0-9_-]{32}$/;
const EMAIL = /^[^\s@]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}$/;
/** The device's one-use challenge that a Tiamat sign-in's nonce is made from. */
const CHALLENGE = /^[A-Za-z0-9_-]{22,64}$/;
const ID_TOKEN = /^[A-Za-z0-9_.-]{20,8192}$/;

type Obj = Record<string, unknown>;

function json(status: number, body: unknown): Response {
  return Response.json(body, { status });
}

function fields(raw: unknown, keys: readonly string[], optional: readonly string[] = []): Obj | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const r = raw as Obj;
  if (Object.keys(r).some((k) => !keys.includes(k) && !optional.includes(k))) return null;
  for (const k of keys) if (typeof r[k] !== 'string' || (r[k] as string).length > 2_000) return null;
  for (const k of optional) if (r[k] !== undefined && (typeof r[k] !== 'string' || (r[k] as string).length > 2_100)) return null;
  if (!DEVICE_KEY.test(r.deviceKey as string)) return null;
  return r;
}

function parseBody(body: Uint8Array<ArrayBuffer>): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(body));
  } catch {
    return null;
  }
}

async function call<T>(ns: DurableObjectNamespace, name: string, op: DeviceOp | PendingOp | BudgetOp | LedgerOp): Promise<T> {
  const res = await ns.get(ns.idFromName(name)).fetch(new Request('https://do/', { method: 'POST', body: JSON.stringify(op) }));
  return (await res.json()) as T;
}

function jwtPayload(token: string): Obj | null {
  try {
    return decodeJwt(token);
  } catch {
    return null;
  }
}

/** The claims of an id token that came straight from the provider's token endpoint over TLS, so they are checked, not its signature. */
function claimsFrom(token: unknown, aud: string, issuers: readonly string[], now: number): Obj | null {
  if (typeof token !== 'string') return null;
  const c = jwtPayload(token);
  if (!c || c.aud !== aud || !issuers.includes(String(c.iss))) return null;
  if (!(typeof c.exp === 'number' && c.exp * 1000 > now)) return null;
  return typeof c.sub === 'string' && c.sub ? c : null;
}

const accountFor = async (provider: string, id: string) => (await sha256Hex(enc.encode(`${provider}:${id}`))).slice(0, 40);

/**
 * The one spelling of an address that names its account: lower case, no `+tag`, and on Gmail no dots either, since
 * those all reach the same inbox and would otherwise each be a new account with its own welcome.
 */
export function canonicalEmail(raw: string): string {
  const email = raw.trim().toLowerCase();
  const at = email.lastIndexOf('@');
  if (at < 0) return email;
  let local = email.slice(0, at);
  let domain = email.slice(at + 1);
  const plus = local.indexOf('+');
  if (plus > 0) local = local.slice(0, plus);
  if (domain === 'googlemail.com') domain = 'gmail.com';
  if (domain === 'gmail.com') local = local.replace(/\./g, '');
  return `${local}@${domain}`;
}

/** The registry that counts one internet address's day, named by a keyed hash so the address itself is never stored. */
export async function ipRegistry(env: Env, request: Request): Promise<string> {
  const ip = addressBucket(request.headers.get('cf-connecting-ip') ?? 'unknown');
  return `ip:${(await sha256Hex(enc.encode(`${env.SESSION_SECRET}\n${ip}`))).slice(0, 40)}`;
}

/**
 * The bot check for a route that asks for one: null lets the request on, otherwise the refusal. A device that already
 * passed it is not asked again. Skipped entirely while no TURNSTILE_SECRET is set.
 */
async function botCheck(env: Env, request: Request, deviceKey: string, token: unknown): Promise<Response | null> {
  if (!env.TURNSTILE_SECRET) return null;
  const known = await call<DeviceReply>(env.DEVICES, deviceKey, { op: 'human' });
  if (known.ok && known.human) return null;
  const verdict = await checkTurnstile(env, request, token);
  if (verdict === 'unreachable') return json(503, { error: 'turnstile_unavailable' });
  if (verdict === 'missing') return json(400, { error: 'turnstile_required' });
  if (verdict !== 'passed') return json(403, { error: 'turnstile_failed' });
  await call<DeviceReply>(env.DEVICES, deviceKey, { op: 'human', set: true });
  return null;
}

/** A six-digit sign-in code, every one equally likely. */
export const emailCode = (): string => String(randomBelow(1_000_000)).padStart(6, '0');

const randomToken = (bytes: number) => b64url(crypto.getRandomValues(new Uint8Array(bytes)));

async function spendNonce(env: Env, deviceKey: string, nonce: string, now: number): Promise<boolean> {
  const r = await call<DeviceReply>(env.DEVICES, deviceKey, { op: 'spendNonce', nonce, forgetAt: now + 2 * MAX_SKEW_MS, now });
  return r.ok;
}

/**
 * The last step of every provider: register the account on this device, find or make its ledger, and mint the
 * session. Signing in from a guest profile keeps that profile: a new account becomes a link to it, and its welcome
 * is added to what the guest had left.
 */
async function finish(env: Env, accountId: string, deviceKey: string, nonce: string, welcome: number, now: number, fromProfile?: string, tiamatId?: string): Promise<Response> {
  const device = await call<DeviceReply>(env.DEVICES, deviceKey, { op: 'signIn', accountId, nonce, forgetAt: now + 2 * MAX_SKEW_MS, now });
  if (!device.ok) return json(401, { error: 'replayed' });
  // The ledger is made here, on first sign-in, so this is where its welcome is decided.
  const grant = device.welcomed ? welcome : 0;
  const found = await call<LedgerReply>(env.ACCOUNTS, accountId, fromProfile ? { op: 'link', profileId: fromProfile } : { op: 'account', welcome: grant });
  const profileId = (found.ok && found.aliasOf) || accountId;
  let ledger = found;
  if (profileId !== accountId) {
    ledger = await call<LedgerReply>(env.ACCOUNTS, profileId, profileId === fromProfile ? { op: 'upgrade', welcome: grant } : { op: 'account', welcome: 0 });
  }
  // The profile that holds the balance, which is the one that announces its changes: a held profile keeps its own.
  if (tiamatId) await call<LedgerReply>(env.ACCOUNTS, profileId, { op: 'tiamatId', id: tiamatId });
  const token = await mintSession(env.SESSION_SECRET, profileId, deviceKey, SESSION_TTL_SECONDS, now);
  // `linked: false` tells the app the new account already had its own allowance, so the held one stayed where it was.
  return json(200, { token, profileId, adventuresLeft: ledger.ok ? ledger.adventures : 0, guest: ledger.guest === true, ...(fromProfile ? { linked: profileId === fromProfile } : {}) });
}

/**
 * POST /v1/profile: a guest profile for a device that has not signed in, with a few adventures. Each device key gets
 * one, and asks after the first get the same one back; each internet address starts only a few new ones a day.
 */
export async function guestProfile(request: Request, body: Uint8Array<ArrayBuffer>, env: Env, adventures: number): Promise<Response> {
  const r = fields(parseBody(body), ['deviceKey'], ['turnstileToken']);
  if (!r) return json(400, { error: 'bad_profile' });
  const deviceKey = r.deviceKey as string;
  const now = Date.now();
  const nonce = await verifySigned(request, body, deviceKey, now);
  if (!nonce || !(await spendNonce(env, deviceKey, nonce, now))) return json(401, { error: 'unsigned' });
  const refused = await botCheck(env, request, deviceKey, r.turnstileToken);
  if (refused) return refused;

  const known = await call<DeviceReply>(env.DEVICES, deviceKey, { op: 'guest' });
  let profileId = known.ok ? known.profileId : undefined;
  if (!profileId) {
    const quota = await call<DeviceReply>(env.DEVICES, await ipRegistry(env, request), { op: 'ipGuest', now });
    if (!quota.ok) return json(429, { error: quota.reason });
    const set = await call<DeviceReply>(env.DEVICES, deviceKey, { op: 'guest', profileId: randomToken(16) });
    profileId = set.ok ? set.profileId : undefined;
    if (!profileId) return json(500, { error: 'no_profile' });
  }
  // A guest profile that has since signed in is an account: only signing in again opens it.
  const ledger = await call<LedgerReply>(env.ACCOUNTS, profileId, { op: 'guest', adventures });
  if (!ledger.ok || !ledger.guest) return json(402, { error: 'sign_in_required' });
  const token = await mintSession(env.SESSION_SECRET, profileId, deviceKey, SESSION_TTL_SECONDS, now);
  return json(200, { token, profileId, adventuresLeft: ledger.adventures, guest: true });
}

async function googleAccount(env: Env, r: Obj, now: number): Promise<string | null> {
  const res = await fetch(env.GOOGLE_TOKEN_URL ?? GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: r.code as string,
      code_verifier: r.codeVerifier as string,
      redirect_uri: r.redirectUri as string,
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
    }).toString(),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) return null;
  const claims = claimsFrom(((await res.json()) as Obj).id_token, env.GOOGLE_CLIENT_ID, GOOGLE_ISSUERS, now);
  return claims ? accountFor('google', claims.sub as string) : null;
}

/** A Tiamat ID token's request: its own shape, since a token is longer than the other proofs' fields may be. */
function tiamatFields(raw: unknown): Obj | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const r = raw as Obj;
  const keys = ['provider', 'idToken', 'challenge', 'deviceKey'];
  if (Object.keys(r).length !== keys.length || !keys.every((k) => typeof r[k] === 'string')) return null;
  return ID_TOKEN.test(r.idToken as string) && CHALLENGE.test(r.challenge as string) && DEVICE_KEY.test(r.deviceKey as string) ? r : null;
}

/**
 * The account a Tiamat ID token proves, with the Tiamat account id it names (`sub`, which the account server sets to
 * the account id its event channel is keyed by), or the response refusing it. The token's nonce must be the one made from the
 * signing device's key and a challenge spent here, so a token taken from one device or request works for no other.
 */
async function tiamatAccount(env: Env, r: Obj, now: number): Promise<{ accountId: string; tiamatId: string } | Response> {
  if (!env.TIAMAT_ORIGIN || !env.TIAMAT_CLIENT_ID) return json(503, { error: 'tiamat_unavailable' });
  const deviceKey = r.deviceKey as string;
  let checked: { sub: string; exp: number };
  try {
    checked = await verifyTiamatIdToken(r.idToken as string, {
      origin: env.TIAMAT_ORIGIN,
      clientId: env.TIAMAT_CLIENT_ID,
      nonce: await tiamatNonce(deviceKey, r.challenge as string),
      now,
    });
  } catch (e) {
    if (e instanceof TiamatTokenError && e.reason === 'unavailable') return json(503, { error: 'tiamat_unavailable' });
    return json(401, { error: 'provider_refused' });
  }
  // Remembered past the token's own expiry, so the same token cannot be spent twice while it is still good.
  const spent = await call<DeviceReply>(env.DEVICES, deviceKey, { op: 'spendNonce', nonce: `tiamat:${r.challenge}`, forgetAt: (checked.exp + 120) * 1000, now });
  if (!spent.ok) return json(401, { error: 'replayed' });
  return { accountId: await accountFor('tiamat', checked.sub), tiamatId: checked.sub };
}

/** POST /v1/session: trade a provider's proof for a session bound to the signing device. */
export async function signIn(request: Request, body: Uint8Array<ArrayBuffer>, env: Env, welcome: number): Promise<Response> {
  const raw = parseBody(body);
  const provider = (raw as Obj | null)?.provider;
  const r =
    provider === 'tiamat'
      ? tiamatFields(raw)
      : provider === 'google'
        ? fields(raw, ['provider', 'code', 'codeVerifier', 'redirectUri', 'deviceKey'])
        : provider === 'apple'
          ? fields(raw, ['provider', 'state', 'ticket', 'deviceKey'])
          : provider === 'email'
            ? fields(raw, ['provider', 'email', 'code', 'deviceKey'])
            : null;
  // Desktop clients redirect only to the loopback address.
  const badGoogle = provider === 'google' && !/^http:\/\/127\.0\.0\.1:\d{1,5}\/[A-Za-z0-9/_-]*$/.test(r?.redirectUri as string);
  const badApple = provider === 'apple' && !(STATE.test(r?.state as string) && STATE.test(r?.ticket as string));
  if (!r || badGoogle || badApple) {
    return json(400, { error: 'bad_sign_in' });
  }
  const now = Date.now();
  // Proof that the caller holds the private half of the key the session will be bound to.
  const nonce = await verifySigned(request, body, r.deviceKey as string, now);
  if (!nonce) return json(401, { error: 'unsigned' });

  let accountId: string | null = null;
  let tiamatId: string | undefined;
  if (provider === 'tiamat') {
    const found = await tiamatAccount(env, r, now);
    if (found instanceof Response) return found;
    accountId = found.accountId;
    tiamatId = found.tiamatId;
  } else if (provider === 'google') {
    accountId = await googleAccount(env, r, now);
  } else if (provider === 'apple') {
    const t = await call<PendingReply>(env.PENDING, `apple-ticket:${r.state}`, { op: 'take', now });
    const v = t.ok ? t.value : undefined;
    if (v && v.ticket === r.ticket && v.deviceKey === r.deviceKey) accountId = String(v.accountId);
  } else {
    const email = canonicalEmail(String(r.email));
    if (!/^\d{6}$/.test(r.code as string)) return json(400, { error: 'bad_sign_in' });
    const check = await call<PendingReply>(env.PENDING, `email:${await sha256Hex(enc.encode(email))}`, {
      op: 'emailCheck',
      codeHash: await sha256Hex(enc.encode(r.code as string)),
      deviceKey: r.deviceKey as string,
      now,
    });
    if (!check.ok) return json(401, { error: check.reason });
    accountId = await accountFor('email', email);
  }
  if (!accountId) return json(401, { error: 'provider_refused' });
  // A session this device already holds, guest or not, is the profile the sign-in attaches to.
  const held = await readSession(request, env.SESSION_SECRET, now);
  const fromProfile = held && held.deviceKey === r.deviceKey ? held.accountId : undefined;
  return finish(env, accountId, r.deviceKey as string, nonce, welcome, now, fromProfile, tiamatId);
}

/** POST /v1/apple/start: remember who is signing in, and give back the Apple page to open. */
export async function appleStart(request: Request, body: Uint8Array<ArrayBuffer>, env: Env): Promise<Response> {
  const raw = parseBody(body);
  const r = fields(raw, ['deviceKey', 'port']);
  if (!r || !/^\d{1,5}$/.test(r.port as string)) return json(400, { error: 'bad_sign_in' });
  const now = Date.now();
  const nonce = await verifySigned(request, body, r.deviceKey as string, now);
  if (!nonce || !(await spendNonce(env, r.deviceKey as string, nonce, now))) return json(401, { error: 'unsigned' });

  const state = randomToken(24);
  const appleNonce = randomToken(24);
  await call<PendingReply>(env.PENDING, `apple:${state}`, {
    op: 'put',
    value: { deviceKey: r.deviceKey, port: r.port, nonce: appleNonce },
    exp: now + APPLE_FLOW_TTL_MS,
  });
  const url = new URL(env.APPLE_AUTH_URL ?? APPLE_AUTH_URL);
  // No scope: TiamatBrowser needs only Apple's stable user id, and without one Apple allows a plain query redirect.
  url.search = new URLSearchParams({
    client_id: env.APPLE_SERVICES_ID,
    redirect_uri: `${new URL(request.url).origin}/v1/apple/callback`,
    response_type: 'code',
    response_mode: 'query',
    state,
    nonce: appleNonce,
  }).toString();
  return json(200, { authUrl: url.toString(), state });
}

/** Apple's client secret: a short-lived ES256 JWT signed with the key from the Apple developer portal. */
export async function appleClientSecret(env: Env, now: number): Promise<string> {
  const key = await importPKCS8(env.APPLE_PRIVATE_KEY, 'ES256');
  const iat = Math.floor(now / 1000);
  return new SignJWT({})
    .setProtectedHeader({ alg: 'ES256', kid: env.APPLE_KEY_ID })
    .setIssuer(env.APPLE_TEAM_ID)
    .setIssuedAt(iat)
    .setExpirationTime(iat + 300)
    .setAudience(APPLE_ISSUER)
    .setSubject(env.APPLE_SERVICES_ID)
    .sign(key);
}

/** GET /v1/apple/callback: Apple's redirect. Exchange the code, then hand a one-use ticket back to the app's loopback page. */
export async function appleCallback(request: Request, env: Env): Promise<Response> {
  const q = new URL(request.url).searchParams;
  const state = q.get('state') ?? '';
  const now = Date.now();
  const flow = STATE.test(state) ? await call<PendingReply>(env.PENDING, `apple:${state}`, { op: 'take', now }) : null;
  const v = flow?.ok ? flow.value : undefined;
  if (!v) return new Response('This sign-in has expired. Start again from Tiamat Browser.', { status: 400 });
  const back = (params: Record<string, string>) =>
    Response.redirect(`http://127.0.0.1:${v.port}/callback?${new URLSearchParams({ state, ...params })}`, 302);

  const code = q.get('code');
  if (!code) return back({ error: q.get('error') ?? 'Apple did not return a sign-in code.' });
  const res = await fetch(env.APPLE_TOKEN_URL ?? APPLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'tiamat-allowance' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: `${new URL(request.url).origin}/v1/apple/callback`,
      client_id: env.APPLE_SERVICES_ID,
      client_secret: await appleClientSecret(env, now),
    }).toString(),
    signal: AbortSignal.timeout(15_000),
  });
  const claims = res.ok ? claimsFrom(((await res.json()) as Obj).id_token, env.APPLE_SERVICES_ID, [APPLE_ISSUER], now) : null;
  if (!claims || claims.nonce !== v.nonce) return back({ error: 'Apple did not confirm the sign-in.' });

  const ticket = randomToken(24);
  await call<PendingReply>(env.PENDING, `apple-ticket:${state}`, {
    op: 'put',
    value: { ticket, deviceKey: v.deviceKey, accountId: await accountFor('apple', claims.sub as string) },
    exp: now + APPLE_TICKET_TTL_MS,
  });
  return back({ ticket });
}

/**
 * POST /v1/email/start: email a six-digit code, within per-address, per-device, per-internet-address and daily
 * limits. The code is keyed by the address's canonical spelling, and sent to the spelling the person typed.
 */
export async function emailStart(request: Request, body: Uint8Array<ArrayBuffer>, env: Env): Promise<Response> {
  const r = fields(parseBody(body), ['email', 'deviceKey'], ['turnstileToken']);
  const typed = String(r?.email ?? '').trim().toLowerCase();
  const email = canonicalEmail(typed);
  if (!r || !EMAIL.test(typed) || !EMAIL.test(email)) return json(400, { error: 'bad_email' });
  if (isThrowawayDomain(email.slice(email.lastIndexOf('@') + 1))) return json(400, { error: 'throwaway_email' });
  const now = Date.now();
  const nonce = await verifySigned(request, body, r.deviceKey as string, now);
  if (!nonce || !(await spendNonce(env, r.deviceKey as string, nonce, now))) return json(401, { error: 'unsigned' });

  const refused = await botCheck(env, request, r.deviceKey as string, r.turnstileToken);
  if (refused) return refused;
  const device = await call<DeviceReply>(env.DEVICES, r.deviceKey as string, { op: 'emailSend', now });
  if (!device.ok) return json(429, { error: device.reason });
  const address = await call<DeviceReply>(env.DEVICES, await ipRegistry(env, request), { op: 'ipEmail', now });
  if (!address.ok) return json(429, { error: address.reason });
  const code = emailCode();
  const issued = await call<PendingReply>(env.PENDING, `email:${await sha256Hex(enc.encode(email))}`, {
    op: 'emailIssue',
    codeHash: await sha256Hex(enc.encode(code)),
    deviceKey: r.deviceKey as string,
    now,
  });
  if (!issued.ok) return json(429, { error: issued.reason });
  const pool = await call<BudgetReply>(env.BUDGET, 'global', { op: 'email', cap: Math.max(0, Number(env.EMAIL_DAILY_CAP) || 0), now });
  if (!pool.ok) return json(429, { error: 'email_daily_cap' });

  const res = await fetch(env.RESEND_URL ?? RESEND_URL, {
    method: 'POST',
    headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      from: env.EMAIL_FROM,
      to: [typed],
      subject: `${code} is your Tiamat Browser sign-in code`,
      text: `Your Tiamat Browser sign-in code is ${code}. It works for 10 minutes.\n\nIf you did not ask for it, ignore this email.`,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  return res.ok ? json(200, { sent: true }) : json(502, { error: 'email_not_sent' });
}
