/**
 * The Browser's one sign-in: the Tiamat account's sign-in asks for identity when its server states it, and the ID
 * token opens free adventures on the real allowance server code. A held signed-in session is linked only after the
 * person says yes; without identity, or with an allowance server that cannot check it yet, nothing changes.
 */

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createPublicKey, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import worker from '../server/allowance/src/worker.js';
import { b64url, mintSession, sha256Hex } from '../server/allowance/src/auth.js';
import { creditsToNano } from '../server/allowance/src/billing.js';
import type { Env } from '../server/allowance/src/env.js';
import { forgetTiamatKeys, tiamatNonce as serverNonce } from '../server/allowance/src/tiamat-id.js';
import { createAllowanceClient } from '../addons/assistant/main/electron/allowance-client.js';
import { ANSWER_EXPIRED, createTiamatLink, type HeldSession, type LinkOutcome, tiamatNonce } from '../addons/assistant/main/electron/allowance-tiamat.js';
import { registerAllowanceHandlers } from '../addons/assistant/main/ipc/allowance-handlers.js';
import { registerAccountLink } from '../electron/addons/account-link.js';
import { createTiamatAccount } from '../electron/tiamat-account.js';
import { createWorkspaceStore } from '../electron/workspace-store.js';
import { makeEnv, SECRET } from './allowance-fakes.js';
import { tiamatServer } from './tiamat-fake-server.js';

const ORIGIN = 'https://account.example.test';
const ALLOWANCE = 'https://allowance.example.test';
const enc = new TextEncoder();

const secure = {
  available: () => true,
  encrypt: (t: string) => Buffer.from(`enc:${t}`).map((b) => b ^ 0x5a),
  decrypt: (b: Buffer) => Buffer.from(b.map((x) => x ^ 0x5a)).toString().replace(/^enc:/, ''),
};

const publicKeyOf = (key: KeyObject): string => {
  const der = createPublicKey(key).export({ format: 'der', type: 'spki' });
  return der.subarray(der.length - 32).toString('base64url');
};
const accountFor = async (provider: string, id: string) => (await sha256Hex(enc.encode(`${provider}:${id}`))).slice(0, 40);
const storage = (env: Env, id: string) => (env.ACCOUNTS as unknown as { storage(n: string): { map: Map<string, unknown> } }).storage(id);
/** A ledger without the request nonces every signed read records: what it holds of value, and the rest of its state. */
const ledgerOf = (env: Env, id: string) => {
  const { nonces: _seen, ...rest } = (storage(env, id).map.get('state') ?? {}) as Record<string, unknown>;
  return structuredClone(rest);
};

/** The fake account server with identity in front of it: the OpenID configuration, the keys, and an ID token answering the authorize request's nonce. */
async function identityServer(on: boolean, sub = 'acct-joe') {
  const base = tiamatServer({ origin: ORIGIN });
  const pair = (await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  const pub = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const authorize: URL[] = [];
  const state = { on, sub };
  async function idToken(nonce: string): Promise<string> {
    const part = (o: unknown) => b64url(enc.encode(JSON.stringify(o)));
    const iat = Math.floor(Date.now() / 1000);
    const signed = `${part({ alg: 'RS256', typ: 'JWT', kid: 'k1' })}.${part({ iss: ORIGIN, aud: 'tiamat-browser', sub: state.sub, iat, exp: iat + 3600, nonce, email: 'joe@example.com', email_verified: true })}`;
    return `${signed}.${b64url(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, enc.encode(signed)))}`;
  }
  const fetchFn = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    if (url.origin === ORIGIN && url.pathname === '/.well-known/openid-configuration') return state.on ? Response.json({ issuer: ORIGIN }) : new Response('', { status: 404 });
    if (url.origin === ORIGIN && url.pathname === '/.well-known/jwks.json') return state.on ? Response.json({ keys: [{ kty: 'RSA', n: pub.n, e: pub.e, kid: 'k1' }] }) : new Response('', { status: 404 });
    if (url.origin === ORIGIN && url.pathname === '/oauth/token') {
      const asked = authorize.at(-1);
      const scopes = (asked?.searchParams.get('scope') ?? '').split(' ');
      if (scopes.includes('openid') && !state.on) return Response.json({ error: 'invalid_scope' }, { status: 400 });
      const answer = (await (await base.fetch(input, init)).json()) as Record<string, unknown>;
      const nonce = asked?.searchParams.get('nonce');
      return Response.json(scopes.includes('openid') && nonce ? { ...answer, id_token: await idToken(nonce) } : answer);
    }
    return base.fetch(input, init);
  }) as typeof fetch;
  /** Follows the sign-in page the way a browser would, and remembers what it asked for. */
  const browser = async (pageUrl: string): Promise<void> => {
    const page = new URL(pageUrl);
    authorize.push(page);
    const res = await fetch(`${page.searchParams.get('redirect_uri')}?code=c&state=${page.searchParams.get('state')}`);
    assert.equal(res.status, 200);
  };
  return { fetch: fetchFn, browser, authorize, state };
}

/** One computer: the Tiamat account service and the free-adventures link, with the allowance server's real code behind `env`. */
function computer(id: Awaited<ReturnType<typeof identityServer>>, env: Env, held: HeldSession | null = null, via: 'dep' | 'registry' | 'none' = 'dep') {
  const key = generateKeyPairSync('ed25519').privateKey;
  const box: { held: HeldSession | null; outcomes: LinkOutcome[] } = { held, outcomes: [] };
  const allowanceFetch = ((input: string | URL | Request, init?: RequestInit) => worker.fetch(new Request(input, init), env)) as typeof fetch;
  const link = createTiamatLink({
    serverUrl: () => ALLOWANCE,
    deviceKey: () => key,
    devicePublicKey: publicKeyOf,
    held: () => box.held,
    save: (s) => void (box.held = { token: s.token, guest: false, tiamatSub: s.tiamatSub }),
    forget: () => void (box.held = null),
    balance: async () => {
      const a = await createAllowanceClient({ baseUrl: ALLOWANCE, sessionToken: box.held?.token ?? '', deviceKey: key, fetchImpl: allowanceFetch }).account();
      return { freeUsesLeft: a.adventuresLeft, credits: a.credits, ...(a.adsOffUntil ? { adsOffUntil: a.adsOffUntil } : {}) };
    },
    fetchImpl: allowanceFetch,
  });
  const watched = {
    ...link,
    finish: async (t: string | null, s: string | null) => {
      const o = await link.finish(t, s);
      box.outcomes.push(o);
      return o;
    },
  };
  const userData = mkdtempSync(join(tmpdir(), 'sb-one-signin-'));
  const account = createTiamatAccount({
    origin: ORIGIN,
    userData,
    workspaceStore: (w) => createWorkspaceStore(userData, undefined, w),
    secure,
    computerName: 'iMac',
    openExternal: id.browser,
    fetchImpl: id.fetch,
    ...(via === 'dep' ? { accountLink: () => watched } : {}),
    startWaitMs: 2_000,
    pullEveryMs: 0,
    signInTimeoutMs: 5_000,
  });
  const off = via === 'registry' ? registerAccountLink(watched) : () => {};
  const profileOf = () => (box.held ? box.held.token.split('.')[1] : null);
  const read = () => createAllowanceClient({ baseUrl: ALLOWANCE, sessionToken: box.held?.token ?? '', deviceKey: key, fetchImpl: allowanceFetch }).account();
  return { key, pub: publicKeyOf(key), box, link, account, profileOf, read, off };
}

let realFetch: typeof fetch;
let jwksFrom: typeof fetch | null = null;

beforeEach(() => {
  forgetTiamatKeys();
  realFetch = globalThis.fetch;
  // The allowance server reads the account server's keys with the global fetch.
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) =>
    jwksFrom && String(input).startsWith(ORIGIN) ? jwksFrom(input, init) : realFetch(input, init)) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  jwksFrom = null;
});

const allowanceEnv = (over: Partial<Env> = {}) => makeEnv({ TIAMAT_ORIGIN: ORIGIN, TIAMAT_CLIENT_ID: 'tiamat-browser', ...over });

/** A signed-in (not guest) allowance profile with a balance, held by `pub`'s device. */
async function heldAccount(env: Env, pub: string): Promise<HeldSession & { profile: string }> {
  const profile = await accountFor('google', 'google-sub-of-a');
  storage(env, profile).map.set('state', { adventures: 12, welcomed: true, runs: {}, day: '', spentTodayNano: 0, reservedNano: 0, paidNano: creditsToNano(400, 3), liteUntil: Date.now() + 30 * 86_400_000, haikuUntil: Date.now() + 30 * 86_400_000 });
  return { profile, token: await mintSession(SECRET, profile, pub, 3600), guest: false };
}

test('the app\'s nonce is the one the allowance server checks', async () => {
  const pub = publicKeyOf(generateKeyPairSync('ed25519').privateKey);
  assert.equal(tiamatNonce(pub, 'challenge-0123456789abc'), await serverNonce(pub, 'challenge-0123456789abc'));
  assert.notEqual(tiamatNonce(pub, 'challenge-0123456789abc'), tiamatNonce(pub, 'challenge-0123456789abd'));
});

test('signing in to Tiamat on a computer with no free-adventures sign-in opens the Tiamat account\'s own', async () => {
  const id = await identityServer(true);
  jwksFrom = id.fetch;
  const env = allowanceEnv();
  const c = computer(id, env);
  const r = await c.account.signIn();
  assert.equal(r.status.signedIn, true);
  const page = id.authorize.at(-1)!;
  assert.equal(page.searchParams.get('scope'), 'store openid email');
  assert.match(page.searchParams.get('nonce') ?? '', /^[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(c.box.outcomes, ['linked']);
  assert.equal(c.box.held?.tiamatSub, 'acct-joe');
  assert.equal(c.profileOf(), await accountFor('tiamat', 'acct-joe'));
  assert.equal((await c.read()).adventuresLeft, 25);
  assert.equal(r.status.identity, true);
  assert.equal(r.status.linkAsk, undefined);
});

test('a guest profile on this computer goes with the Tiamat sign-in without asking, as it does today', async () => {
  const id = await identityServer(true);
  jwksFrom = id.fetch;
  const env = allowanceEnv({ GUEST_ADVENTURES: '3' });
  const c = computer(id, env);
  const guestProfile = 'guest-profile-of-this-computer';
  storage(env, guestProfile).map.set('state', { adventures: 2, welcomed: true, runs: {}, day: '', spentTodayNano: 0, reservedNano: 0, guest: true });
  c.box.held = { token: await mintSession(SECRET, guestProfile, c.pub, 3600), guest: true };
  await c.account.signIn();
  assert.deepEqual(c.box.outcomes, ['linked']);
  assert.equal(c.profileOf(), guestProfile);
  assert.equal((await c.read()).adventuresLeft, 27);
});

test('with a signed-in free-adventures session held, the sign-in asks first, and "keep" links that profile with its balance', async () => {
  const id = await identityServer(true);
  jwksFrom = id.fetch;
  const env = allowanceEnv();
  const c = computer(id, env);
  const held = await heldAccount(env, c.pub);
  c.box.held = held;
  const before = await c.read();
  assert.equal(before.credits, 400);
  const ledgerBefore = ledgerOf(env, held.profile);

  const r = await c.account.signIn();
  assert.deepEqual(c.box.outcomes, ['asked']);
  assert.equal(c.box.held?.token, held.token, 'nothing is linked or replaced before the answer');
  assert.equal(storage(env, await accountFor('tiamat', 'acct-joe')).map.get('state'), undefined, 'the server has not been told yet');
  assert.deepEqual(r.status.linkAsk, { freeUsesLeft: 12, credits: 400, adsOffUntil: before.adsOffUntil });
  assert.deepEqual((await c.account.status()).linkAsk, r.status.linkAsk, 'the ask stays until it is answered');

  assert.equal(await c.link.answer(true), 'linked');
  assert.equal(c.profileOf(), held.profile);
  assert.equal(c.box.held?.tiamatSub, 'acct-joe');
  const after = await c.read();
  assert.equal(after.credits, 400);
  assert.equal(after.adventuresLeft, 12);
  assert.equal(after.adsOffUntil, before.adsOffUntil);
  // The only change on the ledger is the Tiamat id the link records, which later credit events publish to.
  assert.deepEqual(ledgerOf(env, held.profile), { ...ledgerBefore, tiamatId: 'acct-joe' });
  assert.equal((await c.account.status()).linkAsk, undefined);
  await assert.rejects(c.link.answer(true), { message: ANSWER_EXPIRED });
});

test('answering "not mine" signs in to the Tiamat account\'s own free adventures and leaves the held balance where it was', async () => {
  const id = await identityServer(true, 'acct-b');
  jwksFrom = id.fetch;
  const env = allowanceEnv();
  const c = computer(id, env);
  const held = await heldAccount(env, c.pub);
  c.box.held = held;
  const ledgerBefore = ledgerOf(env, held.profile);
  await c.account.signIn();
  assert.deepEqual(c.box.outcomes, ['asked']);
  assert.equal(await c.link.answer(false), 'linked');
  assert.equal(c.profileOf(), await accountFor('tiamat', 'acct-b'));
  assert.notEqual(c.profileOf(), held.profile);
  const mine = await c.read();
  assert.equal(mine.credits, 0);
  assert.equal(mine.adsOffUntil, undefined);
  assert.deepEqual(ledgerOf(env, held.profile), ledgerBefore);
  const alias = storage(env, await accountFor('tiamat', 'acct-b')).map.get('state') as Record<string, unknown>;
  assert.equal(alias.aliasOf, undefined, 'the Tiamat id was never pointed at the held profile');
});

test('with no identity on the account server, the sign-in is today\'s: no openid scope, no nonce, and the held session is untouched', async () => {
  const id = await identityServer(false);
  jwksFrom = id.fetch;
  const env = allowanceEnv();
  const c = computer(id, env);
  const held = await heldAccount(env, c.pub);
  c.box.held = held;
  const r = await c.account.signIn();
  assert.equal(r.status.signedIn, true);
  const page = id.authorize.at(-1)!;
  assert.equal(page.searchParams.get('scope'), 'store');
  assert.equal(page.searchParams.get('nonce'), null);
  assert.deepEqual(c.box.outcomes, []);
  assert.equal(c.box.held, held);
  assert.equal(r.status.identity, false);
  assert.equal(r.status.linkAsk, undefined);
  // Signing out of Tiamat leaves a session the Tiamat sign-in did not open.
  await c.account.signOut();
  assert.equal(c.box.held, held);
});

test('an allowance server that cannot check Tiamat tokens yet leaves this computer\'s free adventures as they were', async () => {
  const id = await identityServer(true);
  jwksFrom = id.fetch;
  const env = allowanceEnv({ TIAMAT_ORIGIN: undefined });
  const c = computer(id, env);
  const guest = { token: await mintSession(SECRET, 'some-guest', c.pub, 3600), guest: true };
  c.box.held = guest;
  const r = await c.account.signIn();
  assert.equal(r.status.signedIn, true);
  assert.deepEqual(c.box.outcomes, ['unavailable']);
  assert.equal(c.box.held, guest);
});

test('signing out of Tiamat ends the free adventures its sign-in opened', async () => {
  const id = await identityServer(true);
  jwksFrom = id.fetch;
  const c = computer(id, allowanceEnv());
  await c.account.signIn();
  assert.equal(c.box.held?.tiamatSub, 'acct-joe');
  await c.account.signOut();
  assert.equal(c.box.held, null);
});

test('the allowance IPC takes the two answers and still refuses anything else', async () => {
  const calls: string[] = [];
  const handlers = new Map<string, (...a: unknown[]) => unknown>();
  registerAllowanceHandlers({ handle: (ch: string, fn: (...a: unknown[]) => unknown) => void handlers.set(ch, fn), on: () => undefined } as never, {
    status: async () => ({ configured: true, signedIn: true, adventuresLeft: 1, providers: [] }),
    signIn: async (p) => void calls.push(p),
    emailStart: async () => undefined,
    emailFinish: async () => undefined,
    signOut: () => undefined,
    outcome: async () => undefined,
    report: async () => undefined,
    setShareDomains: () => undefined,
  });
  const signIn = handlers.get('allowance:sign-in')!;
  await signIn({}, 'tiamat-keep');
  await signIn({}, 'tiamat-separate');
  await assert.rejects(async () => signIn({}, 'tiamat'), /Unknown sign-in provider/);
  assert.deepEqual(calls, ['tiamat-keep', 'tiamat-separate']);
});

test('the sign-in reaches free adventures through the link an add-on registered, and with none registered it stays an ordinary sign-in', async () => {
  const id = await identityServer(true);
  jwksFrom = id.fetch;
  const bare = computer(id, allowanceEnv(), null, 'none');
  await bare.account.signIn();
  const asked = id.authorize.at(-1)!;
  assert.equal(asked.searchParams.get('scope'), 'store', 'no add-on: no openid scope');
  assert.equal(asked.searchParams.get('nonce'), null);
  assert.deepEqual(bare.box.outcomes, []);

  const withAddon = computer(id, allowanceEnv(), null, 'registry');
  try {
    await withAddon.account.signIn();
    assert.equal(id.authorize.at(-1)!.searchParams.get('scope'), 'store openid email', 'positive control: the registered link is used');
    assert.deepEqual(withAddon.box.outcomes, ['linked']);
  } finally {
    withAddon.off();
  }
});
