/**
 * server/allowance sign-in with a Tiamat account ID token: the token's checks, its nonce tied to the signing device
 * and spent once, and a held session linking to the Tiamat id without moving anything on the ledger.
 */

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../server/allowance/src/worker.js';
import { b64url, hmacHex, mintSession, sha256Hex, signingString } from '../server/allowance/src/auth.js';
import { creditsToNano } from '../server/allowance/src/billing.js';
import type { Env } from '../server/allowance/src/env.js';
import { forgetTiamatKeys, tiamatNonce } from '../server/allowance/src/tiamat-id.js';
import { readFileSync } from 'node:fs';
import { makeEnv, SECRET } from './allowance-fakes.js';

const ORIGIN = 'https://account.tiamat.test';
const CLIENT = 'tiamat-browser';
const KID = 'key-1';
const WEBHOOK_SECRET = 'pdl_ntfset_test_secret';
const enc = new TextEncoder();

interface Dev {
  pub: string;
  priv: CryptoKey;
}

async function newDevice(): Promise<Dev> {
  const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  return { pub: b64url(await crypto.subtle.exportKey('raw', pair.publicKey)), priv: pair.privateKey };
}

const rsa = () =>
  crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']) as Promise<CryptoKeyPair>;

let signing: CryptoKeyPair;
let jwks: () => Response;
let jwksReads = 0;
const realFetch = globalThis.fetch;

async function token(claims: Record<string, unknown>, over: { key?: CryptoKey; alg?: string; kid?: string } = {}): Promise<string> {
  const part = (o: unknown) => b64url(enc.encode(JSON.stringify(o)));
  const signed = `${part({ alg: over.alg ?? 'RS256', typ: 'JWT', kid: over.kid ?? KID })}.${part(claims)}`;
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', over.key ?? signing.privateKey, enc.encode(signed));
  return `${signed}.${b64url(sig)}`;
}

const challenge = () => b64url(crypto.getRandomValues(new Uint8Array(16)));

/** Claims the account server would issue for `sub`, answering `dev`'s `ch`. */
async function claims(dev: Dev, ch: string, sub = 'acct-joe', over: Record<string, unknown> = {}) {
  const iat = Math.floor(Date.now() / 1000);
  return { iss: ORIGIN, aud: CLIENT, sub, iat, exp: iat + 3600, nonce: await tiamatNonce(dev.pub, ch), email: 'joe@example.com', email_verified: true, ...over };
}

async function signed(env: Env, dev: Dev, method: string, path: string, body: unknown, bearer?: string) {
  const bytes = enc.encode(body === undefined ? '' : JSON.stringify(body));
  const time = String(Date.now());
  const nonce = crypto.randomUUID();
  const sig = await crypto.subtle.sign({ name: 'Ed25519' }, dev.priv, enc.encode(signingString(method, path, time, nonce, await sha256Hex(bytes))));
  const res = await worker.fetch(
    new Request(`https://allowance.test${path}`, {
      method,
      headers: { 'x-sb-time': time, 'x-sb-nonce': nonce, 'x-sb-signature': b64url(sig), ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
      ...(method === 'GET' ? {} : { body: bytes }),
    }),
    env,
  );
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

const tiamatSignIn = (env: Env, dev: Dev, idToken: string, ch: string, held?: string) =>
  signed(env, dev, 'POST', '/v1/session', { provider: 'tiamat', idToken, challenge: ch, deviceKey: dev.pub }, held);

const accountFor = async (provider: string, id: string) => (await sha256Hex(enc.encode(`${provider}:${id}`))).slice(0, 40);
const storage = (env: Env, id: string) => (env.ACCOUNTS as unknown as { storage(n: string): { map: Map<string, unknown> } }).storage(id);

const tiamatEnv = (over: Partial<Env> = {}) =>
  makeEnv({
    TIAMAT_ORIGIN: ORIGIN,
    TIAMAT_CLIENT_ID: CLIENT,
    PADDLE_CATALOG: JSON.stringify({ pack: { price: 'pri_pack25', credits: 2500, maxQuantity: 4 } }),
    PADDLE_WEBHOOK_SECRET: WEBHOOK_SECRET,
    PADDLE_API_KEY: 'pdl_sdbx_apikey_test',
    PADDLE_API_BASE: 'https://paddle.test',
    ...over,
  });

beforeEach(async () => {
  forgetTiamatKeys();
  signing = await rsa();
  jwksReads = 0;
  const pub = await crypto.subtle.exportKey('jwk', signing.publicKey);
  jwks = () => Response.json({ keys: [{ kty: 'RSA', n: pub.n, e: pub.e, alg: 'RS256', use: 'sig', kid: KID }] });
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === `${ORIGIN}/.well-known/jwks.json`) {
      jwksReads += 1;
      return jwks();
    }
    if (url.startsWith('https://paddle.test')) return Response.json({ data: {} });
    throw new Error(`unexpected fetch ${url}`);
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

test('a Tiamat ID token with no held session signs in to a new profile of its own, keyed by the Tiamat id', async () => {
  const env = tiamatEnv();
  const dev = await newDevice();
  const ch = challenge();
  const r = await tiamatSignIn(env, dev, await token(await claims(dev, ch)), ch);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.profileId, await accountFor('tiamat', 'acct-joe'));
  assert.equal(r.json.adventuresLeft, 25);
  assert.equal(r.json.linked, undefined);
  const acct = await signed(env, dev, 'GET', '/v1/account', undefined, r.json.token as string);
  assert.equal(acct.status, 200);
  assert.equal(acct.json.paid, false);
  assert.equal(acct.json.credits ?? 0, 0);
  assert.equal(acct.json.adsOffUntil, undefined);
});

test('a fresh Tiamat sign-in on a device that holds nothing never lands on another person\'s profile', async () => {
  const env = tiamatEnv();
  const someone = await newDevice();
  storage(env, 'someone-else').map.set('state', { adventures: 9, welcomed: true, runs: {}, day: '', spentTodayNano: 0, reservedNano: 0, paidNano: creditsToNano(500, 3) });
  const held = await mintSession(SECRET, 'someone-else', someone.pub, 3600);
  const dev = await newDevice();
  const ch = challenge();
  // Another device's session is not this device's to link, even when it is sent along.
  const r = await tiamatSignIn(env, dev, await token(await claims(dev, ch, 'acct-new')), ch, held);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.profileId, await accountFor('tiamat', 'acct-new'));
  assert.notEqual(r.json.profileId, 'someone-else');
  const acct = await signed(env, dev, 'GET', '/v1/account', undefined, r.json.token as string);
  assert.equal(acct.json.paid, false);
});

for (const [what, over, alg] of [
  ['another app\'s audience', { aud: 'tiamat-notes' }, undefined],
  ['another issuer', { iss: 'https://evil.test' }, undefined],
  ['an expired token', { iat: Math.floor(Date.now() / 1000) - 7200, exp: Math.floor(Date.now() / 1000) - 3600 }, undefined],
  ['an audience list with no azp', { aud: [CLIENT, 'tiamat-notes'] }, undefined],
  ['a token with no subject', { sub: '' }, undefined],
  ['a token signed with another algorithm named', {}, 'RS512'],
] as const) {
  test(`a Tiamat sign-in is refused for ${what}`, async () => {
    const env = tiamatEnv();
    const dev = await newDevice();
    const ch = challenge();
    const r = await tiamatSignIn(env, dev, await token({ ...(await claims(dev, ch)), ...over }, alg ? { alg } : {}), ch);
    assert.equal(r.status, 401, JSON.stringify(r.json));
    assert.equal(r.json.error, 'provider_refused');
    assert.equal(r.json.token, undefined);
  });
}

test('a Tiamat sign-in is refused for a bad signature: another key, or claims changed after signing', async () => {
  const env = tiamatEnv();
  const dev = await newDevice();
  const ch = challenge();
  const other = await rsa();
  const forged = await tiamatSignIn(env, dev, await token(await claims(dev, ch), { key: other.privateKey }), ch);
  assert.equal(forged.status, 401);
  assert.equal(forged.json.error, 'provider_refused');
  const good = await token(await claims(dev, ch));
  const [h, , s] = good.split('.');
  const swapped = `${h}.${b64url(enc.encode(JSON.stringify(await claims(dev, ch, 'acct-victim'))))}.${s}`;
  const tampered = await tiamatSignIn(env, dev, swapped, ch);
  assert.equal(tampered.status, 401);
  assert.equal(tampered.json.error, 'provider_refused');
  const unknownKey = await tiamatSignIn(env, dev, await token(await claims(dev, ch), { kid: 'key-nobody-published' }), ch);
  assert.equal(unknownKey.status, 401);
  // The token was good all along, and its challenge was not spent by the refusals.
  assert.equal((await tiamatSignIn(env, dev, good, ch)).status, 200);
});

test('a token whose nonce answers another device is refused, even when that device\'s challenge is sent with it', async () => {
  const env = tiamatEnv();
  const owner = await newDevice();
  const thief = await newDevice();
  const ch = challenge();
  const stolen = await token(await claims(owner, ch));
  const r = await tiamatSignIn(env, thief, stolen, ch);
  assert.equal(r.status, 401);
  assert.equal(r.json.error, 'provider_refused');
  assert.equal((await tiamatSignIn(env, owner, stolen, ch)).status, 200);
});

test('a token with a nonce for another challenge, or none, is refused', async () => {
  const env = tiamatEnv();
  const dev = await newDevice();
  const ch = challenge();
  const wrong = await tiamatSignIn(env, dev, await token(await claims(dev, challenge())), ch);
  assert.equal(wrong.status, 401);
  const { nonce: _dropped, ...noNonce } = await claims(dev, ch);
  const none = await tiamatSignIn(env, dev, await token(noNonce), ch);
  assert.equal(none.status, 401);
});

test('a replayed Tiamat token and challenge are refused the second time', async () => {
  const env = tiamatEnv();
  const dev = await newDevice();
  const ch = challenge();
  const idToken = await token(await claims(dev, ch));
  assert.equal((await tiamatSignIn(env, dev, idToken, ch)).status, 200);
  const again = await tiamatSignIn(env, dev, idToken, ch);
  assert.equal(again.status, 401);
  assert.equal(again.json.error, 'replayed');
});

test('the Tiamat sign-in answers 503 tiamat_unavailable, and mints nothing, while the account server publishes no keys', async () => {
  const dev = await newDevice();
  const ch = challenge();
  const idToken = await token(await claims(dev, ch));
  jwks = () => new Response('Not found', { status: 404 });
  const off = await tiamatSignIn(tiamatEnv(), dev, idToken, ch);
  assert.equal(off.status, 503);
  assert.equal(off.json.error, 'tiamat_unavailable');
  assert.equal(off.json.token, undefined);
  jwks = () => Response.json({ keys: [] });
  forgetTiamatKeys();
  assert.equal((await tiamatSignIn(tiamatEnv(), dev, idToken, ch)).json.error, 'tiamat_unavailable');
  const unset = await tiamatSignIn(tiamatEnv({ TIAMAT_ORIGIN: undefined }), dev, idToken, ch);
  assert.equal(unset.status, 503);
  assert.equal(unset.json.error, 'tiamat_unavailable');
});

test('the keys are read once and kept, and a token naming an unknown key does not read them again at once', async () => {
  const env = tiamatEnv();
  const dev = await newDevice();
  for (let i = 0; i < 3; i += 1) {
    const ch = challenge();
    assert.equal((await tiamatSignIn(env, dev, await token(await claims(dev, ch)), ch)).status, 200);
  }
  const ch = challenge();
  await tiamatSignIn(env, dev, await token(await claims(dev, ch), { kid: 'made-up' }), ch);
  await tiamatSignIn(env, dev, await token(await claims(dev, ch), { kid: 'made-up-2' }), ch);
  assert.equal(jwksReads, 1);
});

test('linking a held signed-in session keeps its profile: adventures, credits, Lite and the plan read the same, and nothing on its ledger moves', async () => {
  const env = tiamatEnv();
  const dev = await newDevice();
  const now = Date.now();
  const heldId = await accountFor('google', 'google-sub-of-joe');
  const heldState = {
    adventures: 12,
    welcomed: true,
    runs: {},
    day: '',
    spentTodayNano: 0,
    reservedNano: 0,
    paidNano: creditsToNano(400, 3),
    bonusNano: creditsToNano(50, 3),
    haikuUntil: now + 30 * 86_400_000,
    liteUntil: now + 30 * 86_400_000,
    liteAutoRenew: true,
    plan: { subId: 'sub_joe', periodEnd: now + 20 * 86_400_000, level: 1000 },
    alpha: true,
    referralCode: 'JOE123',
  };
  storage(env, heldId).map.set('state', structuredClone(heldState));
  const held = await mintSession(SECRET, heldId, dev.pub, 3600);
  const before = await signed(env, dev, 'GET', '/v1/account', undefined, held);
  assert.equal(before.status, 200);
  assert.equal(before.json.adventuresLeft, 12);
  assert.equal(before.json.credits, 450, 'bought and bonus credits together');
  assert.equal(before.json.bonusCredits, 50);
  assert.ok(typeof before.json.adsOffUntil === 'string', 'Lite keeps ads off');
  assert.ok(before.json.plan, 'the monthly plan shows');
  const ledgerBefore = structuredClone(storage(env, heldId).map.get('state'));

  const ch = challenge();
  const r = await tiamatSignIn(env, dev, await token(await claims(dev, ch)), ch, held);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.profileId, heldId);
  assert.equal(r.json.linked, true);
  assert.deepEqual(storage(env, heldId).map.get('state'), { ...(ledgerBefore as object), tiamatId: 'acct-joe' }, 'the held ledger is not re-keyed, and gains only the Tiamat id its credits are announced to');
  const tiamatId = await accountFor('tiamat', 'acct-joe');
  const alias = storage(env, tiamatId).map.get('state') as Record<string, unknown>;
  assert.equal(alias.aliasOf, heldId);
  assert.equal(alias.paidNano, undefined, 'no balance is copied to the Tiamat id');

  const after = await signed(env, dev, 'GET', '/v1/account', undefined, r.json.token as string);
  assert.equal(after.status, 200);
  assert.deepEqual(after.json, before.json);

  // A later sign-in with the Tiamat account alone, on another device, reaches the same profile.
  const laptop = await newDevice();
  const ch2 = challenge();
  const again = await tiamatSignIn(env, laptop, await token(await claims(laptop, ch2)), ch2);
  assert.equal(again.json.profileId, heldId);
});

test('Paddle\'s allowance_account id keeps crediting the linked profile that the Tiamat session reads', async () => {
  const env = tiamatEnv();
  const dev = await newDevice();
  const heldId = await accountFor('email', 'joe@example.com');
  storage(env, heldId).map.set('state', { adventures: 5, welcomed: true, runs: {}, day: '', spentTodayNano: 0, reservedNano: 0, paidNano: creditsToNano(100, 3) });
  const ch = challenge();
  const r = await tiamatSignIn(env, dev, await token(await claims(dev, ch)), ch, await mintSession(SECRET, heldId, dev.pub, 3600));
  assert.equal(r.json.profileId, heldId);
  const raw = JSON.stringify({
    event_type: 'transaction.completed',
    data: { id: 'txn_after_link', status: 'completed', custom_data: { product: 'browser', allowance_account: heldId }, items: [{ price: { id: 'pri_pack25' }, quantity: 1 }], details: { totals: { subtotal: '1000' } } },
  });
  const ts = String(Math.floor(Date.now() / 1000));
  const hook = await worker.fetch(new Request('https://allowance.test/v1/paddle', { method: 'POST', headers: { 'paddle-signature': `ts=${ts};h1=${await hmacHex(WEBHOOK_SECRET, `${ts}:${raw}`)}` }, body: raw }), env);
  assert.equal(hook.status, 200);
  const acct = await signed(env, dev, 'GET', '/v1/account', undefined, r.json.token as string);
  assert.equal(acct.json.credits, 2600);
});

test('a held guest profile becomes the Tiamat account\'s, with the welcome added, as with the other sign-ins', async () => {
  const env = tiamatEnv({ GUEST_ADVENTURES: '3' });
  const dev = await newDevice();
  const guest = await signed(env, dev, 'POST', '/v1/profile', { deviceKey: dev.pub });
  assert.equal(guest.status, 200);
  const ch = challenge();
  const r = await tiamatSignIn(env, dev, await token(await claims(dev, ch)), ch, guest.json.token as string);
  assert.equal(r.json.profileId, guest.json.profileId);
  assert.equal(r.json.adventuresLeft, 28);
  assert.equal(r.json.guest, false);
});

test('a Tiamat account that already has a ledger keeps it, and the held profile stays where it was (linked: false)', async () => {
  const env = tiamatEnv();
  const first = await newDevice();
  const ch1 = challenge();
  const own = await tiamatSignIn(env, first, await token(await claims(first, ch1)), ch1);
  assert.equal(own.status, 200);

  const dev = await newDevice();
  const heldId = await accountFor('apple', 'apple-sub-of-joe');
  storage(env, heldId).map.set('state', { adventures: 7, welcomed: true, runs: {}, day: '', spentTodayNano: 0, reservedNano: 0, paidNano: creditsToNano(300, 3) });
  const ledgerBefore = structuredClone(storage(env, heldId).map.get('state'));
  const ch2 = challenge();
  const r = await tiamatSignIn(env, dev, await token(await claims(dev, ch2)), ch2, await mintSession(SECRET, heldId, dev.pub, 3600));
  assert.equal(r.status, 200);
  assert.equal(r.json.profileId, own.json.profileId);
  assert.equal(r.json.linked, false);
  assert.deepEqual(storage(env, heldId).map.get('state'), ledgerBefore, 'the profile that stayed behind learns no Tiamat id');
  assert.equal((storage(env, own.json.profileId as string).map.get('state') as Record<string, unknown>).tiamatId, 'acct-joe');
});

test('a Tiamat sign-in stores the token\'s subject on the profile that holds the balance, and leaves the profile id derived as before', async () => {
  const env = tiamatEnv();
  const dev = await newDevice();
  const ch = challenge();
  const r = await tiamatSignIn(env, dev, await token(await claims(dev, ch, 'acct-fresh')), ch);
  assert.equal(r.json.profileId, await accountFor('tiamat', 'acct-fresh'));
  assert.equal((storage(env, r.json.profileId as string).map.get('state') as Record<string, unknown>).tiamatId, 'acct-fresh');

  // Negative control: a profile made without a Tiamat sign-in has no Tiamat id to announce to.
  const guestDev = await newDevice();
  const guest = await signed(env, guestDev, 'POST', '/v1/profile', { deviceKey: guestDev.pub });
  assert.equal(guest.status, 200);
  assert.equal((storage(env, guest.json.profileId as string).map.get('state') as Record<string, unknown>).tiamatId, undefined);
});

test('a pack bought after a linked Tiamat sign-in is announced to the Tiamat account\'s object, and one bought by a Google account is announced to none', async () => {
  const published: string[] = [];
  const events = {
    idFromName: (name: string) => ({ toString: () => name }),
    get: (id: { toString(): string }) => ({
      fetch: async (r: Request) => {
        published.push(`${id.toString()} ${r.method} ${new URL(r.url).pathname}`);
        return new Response(null, { status: 204 });
      },
    }),
  };
  const env = tiamatEnv({ ACCOUNT_EVENTS: events });
  const dev = await newDevice();
  const heldId = await accountFor('email', 'joe@example.com');
  storage(env, heldId).map.set('state', { adventures: 5, welcomed: true, runs: {}, day: '', spentTodayNano: 0, reservedNano: 0 });
  const ch = challenge();
  const r = await tiamatSignIn(env, dev, await token(await claims(dev, ch, 'acct-joe')), ch, await mintSession(SECRET, heldId, dev.pub, 3600));
  assert.equal(r.json.profileId, heldId);
  assert.deepEqual(published, [], 'signing in moves no credits');

  const buy = async (account: string, txn: string) => {
    const raw = JSON.stringify({
      event_type: 'transaction.completed',
      data: { id: txn, status: 'completed', custom_data: { product: 'browser', allowance_account: account }, items: [{ price: { id: 'pri_pack25' }, quantity: 1 }], details: { totals: { subtotal: '1000' } } },
    });
    const ts = String(Math.floor(Date.now() / 1000));
    const hook = await worker.fetch(new Request('https://allowance.test/v1/paddle', { method: 'POST', headers: { 'paddle-signature': `ts=${ts};h1=${await hmacHex(WEBHOOK_SECRET, `${ts}:${raw}`)}` }, body: raw }), env);
    assert.equal(hook.status, 200);
  };
  await buy(heldId, 'txn_linked');
  assert.deepEqual(published, ['acct-joe POST /publish/credits']);
  await buy(heldId, 'txn_linked');
  assert.equal(published.length, 1, 'a transaction Paddle sends again credits nothing, so says nothing');

  const googleId = await accountFor('google', 'google-sub-of-someone');
  storage(env, googleId).map.set('state', { adventures: 5, welcomed: true, runs: {}, day: '', spentTodayNano: 0, reservedNano: 0 });
  await buy(googleId, 'txn_google');
  assert.equal(published.length, 1);
  assert.equal((storage(env, googleId).map.get('state') as Record<string, unknown>).paidNano, creditsToNano(2500, 3), 'the credits still landed');
});

test('the older Apple, Google and email routes still answer for builds that predate the Tiamat sign-in', async () => {
  const env = tiamatEnv();
  const dev = await newDevice();
  const r = await signed(env, dev, 'POST', '/v1/session', { provider: 'email', email: 'joe@example.com', code: '123456', deviceKey: dev.pub });
  // No code was sent, so the route itself answers: it is not refused as an unknown provider.
  assert.equal(r.status, 401);
  assert.notEqual(r.json.error, 'bad_sign_in');
  const unknown = await signed(env, dev, 'POST', '/v1/session', { provider: 'myspace', deviceKey: dev.pub });
  assert.equal(unknown.json.error, 'bad_sign_in');
});

test('interop: a token the account server\'s own signer made is accepted, and refused where keepwell\'s verifyIdToken refuses it', async () => {
  const { verifyIdToken } = await import('@jojos-creations/keepwell/node');
  const { verifyTiamatIdToken } = await import('../server/allowance/src/tiamat-id.js');
  const v = JSON.parse(readFileSync(new URL('./fixtures/tiamat-id-token-interop.json', import.meta.url), 'utf8')) as {
    origin: string; clientId: string; deviceKey: string; challenge: string; now: number; subject: string; idToken: string; jwks: unknown;
  };
  const keysAt = (origin: string) => (async (u: RequestInfo | URL) => (String(u) === `${origin}/.well-known/jwks.json` ? Response.json(v.jwks) : new Response('', { status: 404 }))) as typeof fetch;
  const nonce = await tiamatNonce(v.deviceKey, v.challenge);
  const cases: { what: string; clientId: string; nonce: string; origin: string; now: number; ok: boolean }[] = [
    { what: 'as issued', clientId: v.clientId, nonce, origin: v.origin, now: v.now, ok: true },
    { what: 'another app', clientId: 'tiamat-notes', nonce, origin: v.origin, now: v.now, ok: false },
    { what: 'another device', clientId: v.clientId, nonce: await tiamatNonce('B'.repeat(43), v.challenge), origin: v.origin, now: v.now, ok: false },
    { what: 'another challenge', clientId: v.clientId, nonce: await tiamatNonce(v.deviceKey, 'another-challenge-000001'), origin: v.origin, now: v.now, ok: false },
    { what: 'two hours on', clientId: v.clientId, nonce, origin: v.origin, now: v.now + 2 * 3_600_000, ok: false },
  ];
  for (const c of cases) {
    forgetTiamatKeys();
    const ours = await verifyTiamatIdToken(v.idToken, { origin: c.origin, clientId: c.clientId, nonce: c.nonce, now: c.now, fetchFn: keysAt(v.origin) }).then((r) => r.sub, () => null);
    const theirs = await verifyIdToken(v.idToken, { provider: 'tiamat', origin: c.origin, clientId: c.clientId, nonce: c.nonce, now: () => c.now, fetch: keysAt(v.origin) }).then((r) => r.subject, () => null);
    assert.equal(ours, c.ok ? v.subject : null, `ours, ${c.what}`);
    assert.equal(theirs, ours, `keepwell agrees, ${c.what}`);
  }
  // Another issuer, with its keys served where it says they are, is still not the account server.
  forgetTiamatKeys();
  const elsewhere = await verifyTiamatIdToken(v.idToken, { origin: 'https://evil.test', clientId: v.clientId, nonce, now: v.now, fetchFn: keysAt('https://evil.test') }).then(() => 'accepted', (e: Error) => e.message);
  assert.equal(elsewhere, 'wrong issuer');
});

test('the token check names why it refused: malformed, unsigned, from the future, or a key that is no RSA key', async () => {
  const { verifyTiamatIdToken } = await import('../server/allowance/src/tiamat-id.js');
  const v = JSON.parse(readFileSync(new URL('./fixtures/tiamat-id-token-interop.json', import.meta.url), 'utf8')) as {
    origin: string; clientId: string; deviceKey: string; challenge: string; now: number; idToken: string; jwks: { keys: Record<string, unknown>[] };
  };
  const keysAt = (jwks: unknown) => (async () => Response.json(jwks)) as unknown as typeof fetch;
  const nonce = await tiamatNonce(v.deviceKey, v.challenge);
  const why = async (idToken: string, over: { now?: number; jwks?: unknown } = {}) => {
    forgetTiamatKeys();
    return verifyTiamatIdToken(idToken, { origin: v.origin, clientId: v.clientId, nonce, now: over.now ?? v.now, fetchFn: keysAt(over.jwks ?? v.jwks) }).then(
      () => 'accepted',
      (e: Error) => e.message,
    );
  };
  const [h, p] = v.idToken.split('.');
  const unsigned = `${b64url(enc.encode(JSON.stringify({ alg: 'none', kid: JSON.parse(Buffer.from(h!, 'base64url').toString()).kid })))}.${p}.`;
  assert.equal(await why(v.idToken), 'accepted');
  assert.equal(await why('not.a.token'), 'not a signed token');
  assert.equal(await why(`${v.idToken}.extra`), 'not a signed token');
  assert.equal(await why(unsigned), 'unexpected signing algorithm');
  const iat = JSON.parse(Buffer.from(p!, 'base64url').toString()).iat as number;
  assert.equal(await why(v.idToken, { now: (iat - 3600) * 1000 }), 'not valid yet');
  const ec = { keys: v.jwks.keys.map((k) => ({ kid: k.kid, kty: 'EC', crv: 'P-256', x: 'AA', y: 'AA' })) };
  assert.equal(await why(v.idToken, { jwks: ec }), 'unknown signing key');
});
