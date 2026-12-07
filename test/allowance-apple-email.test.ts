/** server/allowance sign-in with Apple (code exchanged on the server, ticket handed back) and with an emailed code. */

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { jwtVerify } from 'jose';
import worker from '../server/allowance/src/worker.js';
import { b64url, sha256Hex, signingString } from '../server/allowance/src/auth.js';
import type { Env } from '../server/allowance/src/env.js';
import { EMAIL_MAX_TRIES, EMAIL_RESEND_MS } from '../server/allowance/src/pending.js';
import { isThrowawayDomain } from '../server/allowance/src/disposable.js';
import { makeEnv } from './allowance-fakes.js';

const SERVICES = 'com.tiamatbrowser.signin';

interface Dev {
  pub: string;
  priv: CryptoKey;
}

async function newDevice(): Promise<Dev> {
  const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  return { pub: b64url(await crypto.subtle.exportKey('raw', pair.publicKey)), priv: pair.privateKey };
}

async function signed(env: Env, signer: CryptoKey, method: string, path: string, body: unknown, token?: string, ip?: string) {
  const bytes = new TextEncoder().encode(body === undefined ? '' : JSON.stringify(body));
  const time = String(Date.now());
  const nonce = crypto.randomUUID();
  const sig = await crypto.subtle.sign({ name: 'Ed25519' }, signer, new TextEncoder().encode(signingString(method, path, time, nonce, await sha256Hex(bytes))));
  const res = await worker.fetch(
    new Request(`https://allowance.test${path}`, {
      method,
      headers: { 'x-sb-time': time, 'x-sb-nonce': nonce, 'x-sb-signature': b64url(sig), ...(token ? { authorization: `Bearer ${token}` } : {}), ...(ip ? { 'cf-connecting-ip': ip } : {}) },
      ...(method === 'GET' ? {} : { body: bytes }),
    }),
    env,
  );
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

function idToken(claims: Record<string, unknown>): string {
  const part = (o: unknown) => b64url(new TextEncoder().encode(JSON.stringify(o)));
  return `${part({ alg: 'RS256' })}.${part(claims)}.sig`;
}

const realFetch = globalThis.fetch;
let sentMail: Array<{ to: string[]; subject: string; text: string; auth: string | null }> = [];
let appleForms: URLSearchParams[] = [];
let appleClaims: (form: URLSearchParams) => Record<string, unknown> | null;
let pem = '';
let applePublic: CryptoKey;

beforeEach(async () => {
  sentMail = [];
  appleForms = [];
  appleClaims = () => null;
  if (!pem) {
    const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
    const der = Buffer.from(await crypto.subtle.exportKey('pkcs8', pair.privateKey)).toString('base64');
    applePublic = pair.publicKey;
    pem = `-----BEGIN PRIVATE KEY-----\n${der.match(/.{1,64}/g)!.join('\n')}\n-----END PRIVATE KEY-----\n`;
  }
  globalThis.fetch = (async (u: RequestInfo | URL, init?: RequestInit) => {
    const url = String(u);
    const headers = new Headers(init?.headers);
    if (url === 'https://resend.test/emails') {
      sentMail.push({ ...JSON.parse(String(init?.body)), auth: headers.get('authorization') });
      return Response.json({ id: 'mail' });
    }
    if (url === 'https://apple.test/token') {
      assert.ok(headers.get('user-agent'), 'Apple refuses token requests without a User-Agent');
      const form = new URLSearchParams(String(init?.body));
      appleForms.push(form);
      const claims = appleClaims(form);
      return claims ? Response.json({ id_token: idToken(claims) }) : Response.json({ error: 'invalid_grant' }, { status: 400 });
    }
    throw new Error(`unexpected fetch ${url}`);
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

const codeIn = (i = sentMail.length - 1) => /\b(\d{6})\b/.exec(sentMail[i]!.text)![1]!;

test('an emailed code signs the device in, once, and only on the device that asked for it', async () => {
  const env = makeEnv();
  const dev = await newDevice();
  const start = await signed(env, dev.priv, 'POST', '/v1/email/start', { email: ' Joe@Example.com ', deviceKey: dev.pub });
  assert.equal(start.status, 200, JSON.stringify(start.json));
  assert.deepEqual(sentMail[0]!.to, ['joe@example.com']);
  assert.equal(sentMail[0]!.auth, 'Bearer re_test');
  const code = codeIn();

  const thief = await newDevice();
  const stolen = await signed(env, thief.priv, 'POST', '/v1/session', { provider: 'email', email: 'joe@example.com', code, deviceKey: thief.pub });
  assert.equal(stolen.status, 401);

  const r = await signed(env, dev.priv, 'POST', '/v1/session', { provider: 'email', email: 'JOE@example.com', code, deviceKey: dev.pub });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.adventuresLeft, 25);
  assert.equal((await signed(env, dev.priv, 'GET', '/v1/account', undefined, String(r.json.token))).json.adventuresLeft, 25);
  const again = await signed(env, dev.priv, 'POST', '/v1/session', { provider: 'email', email: 'joe@example.com', code, deviceKey: dev.pub });
  assert.equal(again.status, 401, 'a code works once');
});

test('a code dies after too many wrong guesses, and resends are spaced out', async () => {
  const env = makeEnv();
  const dev = await newDevice();
  const body = { email: 'joe@example.com', deviceKey: dev.pub };
  assert.equal((await signed(env, dev.priv, 'POST', '/v1/email/start', body)).status, 200);
  assert.equal((await signed(env, dev.priv, 'POST', '/v1/email/start', body)).status, 429, `no resend within ${EMAIL_RESEND_MS} ms`);
  assert.equal(sentMail.length, 1);
  const code = codeIn();
  const wrong = code === '000000' ? '000001' : '000000';
  for (let i = 0; i < EMAIL_MAX_TRIES; i++) {
    const r = await signed(env, dev.priv, 'POST', '/v1/session', { provider: 'email', email: 'joe@example.com', code: wrong, deviceKey: dev.pub });
    assert.equal(r.json.error, 'wrong_code');
  }
  const late = await signed(env, dev.priv, 'POST', '/v1/session', { provider: 'email', email: 'joe@example.com', code, deviceKey: dev.pub });
  assert.equal(late.status, 401);
  assert.equal(late.json.error, 'expired');
});

test('email sign-in refuses bad and throwaway addresses and stops at the daily mail cap', async () => {
  const env = makeEnv({ EMAIL_DAILY_CAP: '2' });
  const dev = await newDevice();
  const start = (email: string) => signed(env, dev.priv, 'POST', '/v1/email/start', { email, deviceKey: dev.pub });
  assert.equal((await start('not-an-address')).json.error, 'bad_email');
  assert.equal((await start('x@mailinator.com')).json.error, 'throwaway_email');
  assert.equal((await start('x@eu.yopmail.com')).json.error, 'throwaway_email');
  assert.equal(isThrowawayDomain('notmailinator.com'), false);
  assert.equal((await start('a@example.com')).status, 200);
  assert.equal((await start('b@example.com')).status, 200);
  assert.equal((await start('c@example.com')).json.error, 'email_daily_cap');
  assert.equal(sentMail.length, 2);
  const stranger = await newDevice();
  const unsigned = await signed(env, stranger.priv, 'POST', '/v1/email/start', { email: 'd@example.com', deviceKey: dev.pub });
  assert.equal(unsigned.status, 401);
});

test('one device can ask for only so many codes a day, across addresses', async () => {
  const env = makeEnv();
  const dev = await newDevice();
  const codes: number[] = [];
  // Each ask comes from its own internet address, so only the device's limit is in play.
  for (let i = 0; i < 11; i++) codes.push((await signed(env, dev.priv, 'POST', '/v1/email/start', { email: `u${i}@example.com`, deviceKey: dev.pub }, undefined, `198.51.100.${i}`)).status);
  assert.deepEqual(codes, [...Array(10).fill(200), 429]);
});

async function appleRoundTrip(env: Env, dev: Dev, port = '53111') {
  const start = await signed(env, dev.priv, 'POST', '/v1/apple/start', { deviceKey: dev.pub, port });
  assert.equal(start.status, 200, JSON.stringify(start.json));
  const auth = new URL(String(start.json.authUrl));
  return { state: String(start.json.state), auth };
}

const callback = (env: Env, q: Record<string, string>) =>
  worker.fetch(new Request(`https://allowance.test/v1/apple/callback?${new URLSearchParams(q)}`), env);

test('Apple: the server exchanges the code with a signed client secret and hands the app a one-use ticket', async () => {
  const env = makeEnv()
  env.APPLE_PRIVATE_KEY = pem;
  const dev = await newDevice();
  const { state, auth } = await appleRoundTrip(env, dev);
  assert.equal(auth.origin + auth.pathname, 'https://appleid.apple.com/auth/authorize');
  assert.equal(auth.searchParams.get('client_id'), SERVICES);
  assert.equal(auth.searchParams.get('redirect_uri'), 'https://allowance.test/v1/apple/callback');
  assert.equal(auth.searchParams.get('response_mode'), 'query');
  assert.equal(auth.searchParams.get('scope'), null);
  const nonce = auth.searchParams.get('nonce');
  appleClaims = () => ({ iss: 'https://appleid.apple.com', aud: SERVICES, sub: 'apple-user', nonce, exp: Date.now() / 1000 + 600 });

  const res = await callback(env, { code: 'c1', state });
  assert.equal(res.status, 302);
  const back = new URL(res.headers.get('location')!);
  assert.equal(back.origin, 'http://127.0.0.1:53111');
  assert.equal(back.searchParams.get('state'), state);
  const ticket = back.searchParams.get('ticket')!;

  // The client secret is an ES256 JWT for this team and Services ID.
  const secret = appleForms[0]!.get('client_secret')!.split('.');
  const claims = JSON.parse(Buffer.from(secret[1]!, 'base64url').toString());
  assert.equal(JSON.parse(Buffer.from(secret[0]!, 'base64url').toString()).kid, 'KEY1234567');
  assert.deepEqual([claims.iss, claims.sub, claims.aud], ['TEAM123456', SERVICES, 'https://appleid.apple.com']);
  assert.equal(Buffer.from(secret[2]!, 'base64url').length, 64);
  // It verifies under the portal key's public half, and lives five minutes.
  const { payload, protectedHeader } = await jwtVerify(secret.join('.'), applePublic, { algorithms: ['ES256'], audience: 'https://appleid.apple.com', issuer: 'TEAM123456', subject: SERVICES });
  assert.equal(protectedHeader.alg, 'ES256');
  assert.equal(payload.exp! - payload.iat!, 300);

  const other = await newDevice();
  const wrongDevice = await signed(env, other.priv, 'POST', '/v1/session', { provider: 'apple', state, ticket, deviceKey: other.pub });
  assert.equal(wrongDevice.status, 401);
  // The ticket was spent by that attempt, so the flow has to start over: a stolen ticket cannot be retried.
  const after = await signed(env, dev.priv, 'POST', '/v1/session', { provider: 'apple', state, ticket, deviceKey: dev.pub });
  assert.equal(after.status, 401);

  const second = await appleRoundTrip(env, dev);
  appleClaims = () => ({ iss: 'https://appleid.apple.com', aud: SERVICES, sub: 'apple-user', nonce: second.auth.searchParams.get('nonce'), exp: Date.now() / 1000 + 600 });
  const t2 = new URL((await callback(env, { code: 'c2', state: second.state })).headers.get('location')!).searchParams.get('ticket')!;
  const ok = await signed(env, dev.priv, 'POST', '/v1/session', { provider: 'apple', state: second.state, ticket: t2, deviceKey: dev.pub });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.equal(ok.json.adventuresLeft, 25);
});

test('Apple: a wrong nonce, audience or issuer, a reused state, or a refused code never yields a ticket', async () => {
  const env = makeEnv();
  env.APPLE_PRIVATE_KEY = pem;
  const dev = await newDevice();
  const bad: Array<(nonce: string | null) => Record<string, unknown> | null> = [
    () => ({ iss: 'https://appleid.apple.com', aud: SERVICES, sub: 's', nonce: 'other', exp: Date.now() / 1000 + 600 }),
    (nonce) => ({ iss: 'https://appleid.apple.com', aud: 'someone-else', sub: 's', nonce, exp: Date.now() / 1000 + 600 }),
    (nonce) => ({ iss: 'https://evil.test', aud: SERVICES, sub: 's', nonce, exp: Date.now() / 1000 + 600 }),
    (nonce) => ({ iss: 'https://appleid.apple.com', aud: SERVICES, sub: 's', nonce, exp: Date.now() / 1000 - 1 }),
    () => null,
  ];
  for (const claims of bad) {
    const { state, auth } = await appleRoundTrip(env, dev);
    appleClaims = () => claims(auth.searchParams.get('nonce'));
    const back = new URL((await callback(env, { code: 'c', state })).headers.get('location')!);
    assert.equal(back.searchParams.get('ticket'), null);
    assert.ok(back.searchParams.get('error'));
    assert.equal((await callback(env, { code: 'c', state })).status, 400, 'a state works once');
  }
  assert.equal((await callback(env, { code: 'c', state: 'x'.repeat(32) })).status, 400);
  const stranger = await newDevice();
  assert.equal((await signed(env, stranger.priv, 'POST', '/v1/apple/start', { deviceKey: dev.pub, port: '1' })).status, 401);
});

test('wrong guesses count per address per day, so asking for a new code does not buy more', async () => {
  const { PendingStore } = await import('../server/allowance/src/pending.js');
  const { FakeStorage } = await import('./allowance-fakes.js');
  const store = new PendingStore({ storage: new FakeStorage() } as never);
  const op = async (o: Record<string, unknown>) => (await (await store.fetch(new Request('https://do/', { method: 'POST', body: JSON.stringify(o) }))).json()) as Record<string, unknown>;
  const day = Date.parse('2026-10-30T08:00:00Z');
  const issue = (now: number) => op({ op: 'emailIssue', codeHash: 'right', deviceKey: 'd', now });
  const guess = (codeHash: string, now: number) => op({ op: 'emailCheck', codeHash, deviceKey: 'd', now });
  assert.equal((await issue(day)).ok, true);
  for (let i = 0; i < EMAIL_MAX_TRIES; i++) assert.equal((await guess('wrong', day + i)).reason, 'wrong_code');
  assert.equal((await issue(day + 2 * EMAIL_RESEND_MS)).reason, 'too_many_today', 'no fresh code once the guesses are spent');
  assert.equal((await guess('right', day + 2 * EMAIL_RESEND_MS)).reason, 'expired');
  // The next day starts over, and a right code clears the count.
  const next = day + 24 * 3600_000;
  assert.equal((await issue(next)).ok, true);
  assert.equal((await guess('wrong', next)).reason, 'wrong_code');
  assert.equal((await guess('right', next)).ok, true);
});

test('an Apple sign-in with a malformed state or ticket is a bad request', async () => {
  const env = makeEnv();
  const dev = await newDevice();
  const r = await signed(env, dev.priv, 'POST', '/v1/session', { provider: 'apple', state: 'x'.repeat(1500), ticket: 'y'.repeat(32), deviceKey: dev.pub });
  assert.equal(r.status, 400);
});
