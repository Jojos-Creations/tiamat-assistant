/** server/allowance sign-in: Google's code exchanged on the server, the session bound to the signing device. */

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../server/allowance/src/worker.js';
import { b64url, sha256Hex, signingString } from '../server/allowance/src/auth.js';
import type { Env } from '../server/allowance/src/env.js';
import { makeEnv } from './allowance-fakes.js';

const CLIENT = 'client-123.apps.googleusercontent.com';
const REDIRECT = 'http://127.0.0.1:53111/callback';

interface Dev {
  pub: string;
  priv: CryptoKey;
}

async function newDevice(): Promise<Dev> {
  const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  return { pub: b64url(await crypto.subtle.exportKey('raw', pair.publicKey)), priv: pair.privateKey };
}

async function signed(env: Env, signer: CryptoKey, method: string, path: string, body: unknown, token?: string, nonce = crypto.randomUUID()) {
  const bytes = new TextEncoder().encode(body === undefined ? '' : JSON.stringify(body));
  const time = String(Date.now());
  const sig = await crypto.subtle.sign({ name: 'Ed25519' }, signer, new TextEncoder().encode(signingString(method, path, time, nonce, await sha256Hex(bytes))));
  const res = await worker.fetch(
    new Request(`https://allowance.test${path}`, {
      method,
      headers: { 'x-sb-time': time, 'x-sb-nonce': nonce, 'x-sb-signature': b64url(sig), ...(token ? { authorization: `Bearer ${token}` } : {}) },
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

let googleCalls: URLSearchParams[] = [];
let claimsFor: (code: string) => Record<string, unknown> | null;
const realFetch = globalThis.fetch;

beforeEach(() => {
  googleCalls = [];
  claimsFor = (code) => ({ iss: 'https://accounts.google.com', aud: CLIENT, sub: `user-${code}`, exp: Date.now() / 1000 + 600 });
  globalThis.fetch = (async (_u: RequestInfo | URL, init?: RequestInit) => {
    const form = new URLSearchParams(String(init?.body));
    googleCalls.push(form);
    const claims = claimsFor(form.get('code') ?? '');
    return claims ? Response.json({ id_token: idToken(claims) }) : Response.json({ error: 'invalid_grant' }, { status: 400 });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

const signInBody = (dev: Dev, code: string, over: Record<string, unknown> = {}) => ({
  provider: 'google',
  code,
  codeVerifier: 'v'.repeat(64),
  redirectUri: REDIRECT,
  deviceKey: dev.pub,
  ...over,
});

test('signing in exchanges the code on the server and returns a session that works for that device only', async () => {
  const env = makeEnv();
  const dev = await newDevice();
  const r = await signed(env, dev.priv, 'POST', '/v1/session', signInBody(dev, 'a'));
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.adventuresLeft, 25);
  const form = googleCalls[0]!;
  assert.equal(form.get('client_secret'), 'google-secret');
  assert.equal(form.get('code_verifier'), 'v'.repeat(64));
  assert.equal(form.get('redirect_uri'), REDIRECT);

  const token = String(r.json.token);
  assert.equal((await signed(env, dev.priv, 'GET', '/v1/account', undefined, token)).json.adventuresLeft, 25);
  const other = await newDevice();
  assert.equal((await signed(env, other.priv, 'GET', '/v1/account', undefined, token)).status, 401);
});

test('a sign-in is refused when Google does not vouch for it or the device did not sign it', async () => {
  const env = makeEnv();
  const dev = await newDevice();
  const stranger = await newDevice();
  assert.equal((await signed(env, stranger.priv, 'POST', '/v1/session', signInBody(dev, 'a'))).status, 401);
  claimsFor = () => ({ iss: 'https://accounts.google.com', aud: 'someone-else', sub: 'x', exp: Date.now() / 1000 + 600 });
  assert.equal((await signed(env, dev.priv, 'POST', '/v1/session', signInBody(dev, 'a'))).status, 401);
  claimsFor = () => ({ iss: 'https://evil.test', aud: CLIENT, sub: 'x', exp: Date.now() / 1000 + 600 });
  assert.equal((await signed(env, dev.priv, 'POST', '/v1/session', signInBody(dev, 'a'))).status, 401);
  claimsFor = () => null;
  assert.equal((await signed(env, dev.priv, 'POST', '/v1/session', signInBody(dev, 'a'))).status, 401);
  assert.equal((await signed(env, dev.priv, 'POST', '/v1/session', signInBody(dev, 'a', { redirectUri: 'https://evil.test/cb' }))).status, 400);
  assert.equal((await signed(env, dev.priv, 'POST', '/v1/session', signInBody(dev, 'a', { accountId: 'me' }))).status, 400);
});

test('only the first two accounts on a device get the welcome, and signing in again grants nothing more', async () => {
  const env = makeEnv();
  const dev = await newDevice();
  const left = async (code: string) => (await signed(env, dev.priv, 'POST', '/v1/session', signInBody(dev, code))).json.adventuresLeft;
  assert.equal(await left('a'), 25);
  assert.equal(await left('b'), 25);
  assert.equal(await left('c'), 0);
  // Account a spends one, then signs in again: still 24, not a fresh 25.
  const token = String((await signed(env, dev.priv, 'POST', '/v1/session', signInBody(dev, 'a'))).json.token);
  assert.equal((await signed(env, dev.priv, 'POST', '/v1/runs', {}, token)).status, 200);
  assert.equal(await left('a'), 24);
});

test('a replayed sign-in is refused', async () => {
  const env = makeEnv();
  const dev = await newDevice();
  const nonce = crypto.randomUUID();
  assert.equal((await signed(env, dev.priv, 'POST', '/v1/session', signInBody(dev, 'a'), undefined, nonce)).status, 200);
  assert.equal((await signed(env, dev.priv, 'POST', '/v1/session', signInBody(dev, 'a'), undefined, nonce)).status, 401);
});
