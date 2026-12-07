/** Emailed sign-in codes: one account per inbox however the address is spelled, and a daily limit per internet address. */

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../server/allowance/src/worker.js';
import { b64url, sha256Hex, signingString } from '../server/allowance/src/auth.js';
import { EMAILS_PER_IP_PER_DAY } from '../server/allowance/src/devices.js';
import type { Env } from '../server/allowance/src/env.js';
import { canonicalEmail } from '../server/allowance/src/signin.js';
import { makeEnv } from './allowance-fakes.js';

interface Dev {
  pub: string;
  priv: CryptoKey;
}

async function newDevice(): Promise<Dev> {
  const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  return { pub: b64url(await crypto.subtle.exportKey('raw', pair.publicKey)), priv: pair.privateKey };
}

async function signed(env: Env, dev: Dev, path: string, body: unknown, ip = '203.0.113.7') {
  const bytes = new TextEncoder().encode(JSON.stringify(body));
  const time = String(Date.now());
  const nonce = crypto.randomUUID();
  const sig = await crypto.subtle.sign({ name: 'Ed25519' }, dev.priv, new TextEncoder().encode(signingString('POST', path, time, nonce, await sha256Hex(bytes))));
  const res = await worker.fetch(
    new Request(`https://allowance.test${path}`, {
      method: 'POST',
      headers: { 'x-sb-time': time, 'x-sb-nonce': nonce, 'x-sb-signature': b64url(sig), 'cf-connecting-ip': ip },
      body: bytes,
    }),
    env,
  );
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

let mail: { to: string; code: string }[] = [];
const realFetch = globalThis.fetch;
beforeEach(() => {
  mail = [];
  globalThis.fetch = (async (u: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(String(u), 'https://resend.test/emails');
    const sent = JSON.parse(String(init?.body)) as { to: string[]; text: string };
    mail.push({ to: sent.to[0]!, code: /\b(\d{6})\b/.exec(sent.text)![1]! });
    return Response.json({ id: 'mail' });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

const start = (env: Env, dev: Dev, email: string, ip?: string) => signed(env, dev, '/v1/email/start', { email, deviceKey: dev.pub }, ip);
/** Forgets the inbox's last code, so a test may ask again without waiting out the resend limit. */
const forget = async (env: Env, email: string) =>
  (env.PENDING as unknown as { storage(n: string): { map: Map<string, unknown> } }).storage(`email:${await sha256Hex(new TextEncoder().encode(canonicalEmail(email)))}`).map.clear();
const finish = (env: Env, dev: Dev, email: string, code: string) => signed(env, dev, '/v1/session', { provider: 'email', email, code, deviceKey: dev.pub });

test('an address has one canonical spelling: case, a +tag, and on Gmail dots and the googlemail domain are dropped', () => {
  assert.equal(canonicalEmail(' Jo.Hn+promo@GoogleMail.com '), 'john@gmail.com');
  assert.equal(canonicalEmail('j.o.h.n@gmail.com'), 'john@gmail.com');
  assert.equal(canonicalEmail('John.Doe+x@Example.COM'), 'john.doe@example.com');
  assert.equal(canonicalEmail('john+a+b@example.com'), 'john@example.com');
  // A tag with nothing before it is not a tag.
  assert.equal(canonicalEmail('+only@example.com'), '+only@example.com');
  assert.equal(canonicalEmail('not-an-address'), 'not-an-address');
});

test('the code goes to the address as typed, and works for any spelling of the same inbox', async () => {
  const env = makeEnv();
  const dev = await newDevice();
  assert.equal((await start(env, dev, 'Jo.Hn+promo@GoogleMail.com')).status, 200);
  assert.equal(mail.at(-1)!.to, 'jo.hn+promo@googlemail.com');
  const first = await finish(env, dev, 'john@gmail.com', mail.at(-1)!.code);
  assert.equal(first.status, 200, JSON.stringify(first.json));

  // Another spelling on another device signs in to the same account.
  const other = await newDevice();
  await forget(env, 'john@gmail.com');
  assert.equal((await start(env, other, 'JOHN@gmail.com', '203.0.113.8')).status, 200);
  const again = await finish(env, other, 'j.o.h.n+x@gmail.com', mail.at(-1)!.code);
  assert.equal(again.status, 200, JSON.stringify(again.json));
  assert.equal(again.json.profileId, first.json.profileId);

  // Outside Gmail, dots stay but a +tag goes.
  const third = await newDevice();
  assert.equal((await start(env, third, 'jane.roe+one@example.com', '203.0.113.9')).status, 200);
  const jane = await finish(env, third, 'Jane.Roe@example.com', mail.at(-1)!.code);
  assert.equal(jane.status, 200);
  const fourth = await newDevice();
  assert.equal((await start(env, fourth, 'janeroe@example.com', '203.0.113.10')).status, 200);
  const notJane = await finish(env, fourth, 'janeroe@example.com', mail.at(-1)!.code);
  assert.notEqual(notJane.json.profileId, jane.json.profileId);
});

test('an address whose canonical form is empty is refused before any code is sent', async () => {
  const env = makeEnv();
  const dev = await newDevice();
  assert.equal((await start(env, dev, '+tag@gmail.com')).json.error, undefined);
  assert.equal((await start(env, dev, '...@gmail.com')).json.error, 'bad_email');
  assert.equal(mail.length, 1);
});

test('one internet address has only a few codes emailed a day, whatever the inboxes and devices', async () => {
  const env = makeEnv();
  const dev = await newDevice();
  for (let i = 0; i < EMAILS_PER_IP_PER_DAY; i++) {
    const r = await start(env, dev, `person${i}@example.com`);
    assert.equal(r.status, 200, JSON.stringify(r.json));
  }
  const stopped = await start(env, await newDevice(), 'another@example.com');
  assert.equal(stopped.status, 429);
  assert.equal(stopped.json.error, 'too_many_emails_from_ip');
  assert.equal(mail.length, EMAILS_PER_IP_PER_DAY);
  assert.equal((await start(env, dev, 'another@example.com', '198.51.100.1')).status, 200);
});
