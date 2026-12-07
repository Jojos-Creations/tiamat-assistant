/** server/allowance: IPv6 counted by /64, and the Turnstile check with its alpha seats. */

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../server/allowance/src/worker.js';
import { b64url, mintSession, sha256Hex, signingString } from '../server/allowance/src/auth.js';
import { EMAILS_PER_IP_PER_DAY, GUEST_PROFILES_PER_IP_PER_DAY } from '../server/allowance/src/devices.js';
import type { Env } from '../server/allowance/src/env.js';
import { addressBucket } from '../server/allowance/src/ip.js';
import { makeEnv, SECRET } from './allowance-fakes.js';

interface Dev {
  pub: string;
  priv: CryptoKey;
}

async function newDevice(): Promise<Dev> {
  const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  return { pub: b64url(await crypto.subtle.exportKey('raw', pair.publicKey)), priv: pair.privateKey };
}

async function signed(env: Env, dev: Dev, method: string, path: string, body: unknown, opts: { token?: string; ip?: string } = {}) {
  const bytes = new TextEncoder().encode(body === undefined ? '' : JSON.stringify(body));
  const time = String(Date.now());
  const nonce = crypto.randomUUID();
  const sig = await crypto.subtle.sign({ name: 'Ed25519' }, dev.priv, new TextEncoder().encode(signingString(method, path, time, nonce, await sha256Hex(bytes))));
  const res = await worker.fetch(
    new Request(`https://allowance.test${path}`, {
      method,
      headers: {
        'x-sb-time': time,
        'x-sb-nonce': nonce,
        'x-sb-signature': b64url(sig),
        'cf-connecting-ip': opts.ip ?? '203.0.113.7',
        ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
      },
      ...(method === 'GET' ? {} : { body: bytes }),
    }),
    env,
  );
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

const realFetch = globalThis.fetch;
let mail = 0;
let verifies: string[] = [];
let siteverify: () => Response | Promise<Response> = () => Response.json({ success: true });

beforeEach(() => {
  mail = 0;
  verifies = [];
  siteverify = () => Response.json({ success: true });
  globalThis.fetch = (async (u: RequestInfo | URL, init?: RequestInit) => {
    const url = String(u);
    if (url === 'https://resend.test/emails') {
      mail += 1;
      return Response.json({ id: 'mail' });
    }
    if (url === 'https://turnstile.test/siteverify') {
      verifies.push(String((init?.body as URLSearchParams).get('response')));
      return siteverify();
    }
    throw new Error(`unexpected fetch ${url}`);
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

test('addressBucket counts IPv6 by /64 in every spelling and IPv4 per address', () => {
  const same = ['2001:db8:1:2::1', '2001:0db8:0001:0002:ffff:ffff:ffff:ffff', '2001:DB8:1:2:0:0:0:0', '[2001:db8:1:2::abcd]', '2001:db8:1:2::1%eth0'];
  for (const ip of same) assert.equal(addressBucket(ip), '2001:db8:1:2::/64', ip);
  assert.notEqual(addressBucket('2001:db8:1:3::1'), addressBucket('2001:db8:1:2::1'));
  assert.equal(addressBucket('::1'), '0:0:0:0::/64');
  assert.equal(addressBucket('::'), '0:0:0:0::/64');
  assert.equal(addressBucket('203.0.113.7'), '203.0.113.7');
  assert.notEqual(addressBucket('203.0.113.8'), addressBucket('203.0.113.7'));
});

test('addressBucket reads an IPv4-mapped IPv6 address as its IPv4 address', () => {
  for (const ip of ['::ffff:203.0.113.7', '::FFFF:cb00:7107', '0:0:0:0:0:ffff:203.0.113.7']) assert.equal(addressBucket(ip), '203.0.113.7', ip);
  assert.equal(addressBucket('203.0.113.7'), addressBucket('::ffff:203.0.113.7'));
});

test('addressBucket keeps what it cannot parse, so it still counts against itself', () => {
  for (const junk of ['unknown', '2001:db8::1::2', '1:2:3:4:5:6:7:8:9', '999.1.1.1', 'g::1']) assert.equal(addressBucket(junk), junk.toLowerCase());
});

test('one IPv6 /64 shares the guest-profile limit however its addresses are spelled', async () => {
  const env = makeEnv({ GUEST_ADVENTURES: '3' });
  const hosts = ['2001:db8:9:9::1', '2001:db8:9:9::2', '2001:0db8:0009:0009:1234:5678:9abc:def0'];
  for (let i = 0; i < GUEST_PROFILES_PER_IP_PER_DAY; i++) {
    const dev = await newDevice();
    assert.equal((await signed(env, dev, 'POST', '/v1/profile', { deviceKey: dev.pub }, { ip: hosts[i % hosts.length] })).status, 200);
  }
  const over = await newDevice();
  assert.equal((await signed(env, over, 'POST', '/v1/profile', { deviceKey: over.pub }, { ip: '2001:db8:9:9:aaaa::5' })).status, 429);
  const other = await newDevice();
  assert.equal((await signed(env, other, 'POST', '/v1/profile', { deviceKey: other.pub }, { ip: '2001:db8:9:8::1' })).status, 200);
});

test('one IPv6 /64 shares the emailed-code limit', async () => {
  const env = makeEnv();
  for (let i = 0; i < EMAILS_PER_IP_PER_DAY; i++) {
    const dev = await newDevice();
    const r = await signed(env, dev, 'POST', '/v1/email/start', { email: `person${i}@example.com`, deviceKey: dev.pub }, { ip: `2001:db8:7:7::${i + 1}` });
    assert.equal(r.status, 200);
  }
  const dev = await newDevice();
  assert.equal((await signed(env, dev, 'POST', '/v1/email/start', { email: 'late@example.com', deviceKey: dev.pub }, { ip: '2001:db8:7:7:1::1' })).status, 429);
  assert.equal(mail, EMAILS_PER_IP_PER_DAY);
});

async function session(accountId: string) {
  const dev = await newDevice();
  return { dev, token: await mintSession(SECRET, accountId, dev.pub, 3600) };
}

const GATED = { TURNSTILE_SECRET: 'turnstile-secret', TURNSTILE_URL: 'https://turnstile.test/siteverify', GUEST_ADVENTURES: '3' };

test('with a Turnstile secret, a profile needs a token that siteverify passes', async () => {
  const env = makeEnv(GATED);
  const dev = await newDevice();
  const none = await signed(env, dev, 'POST', '/v1/profile', { deviceKey: dev.pub });
  assert.deepEqual([none.status, none.json.error], [400, 'turnstile_required']);

  siteverify = () => Response.json({ success: false });
  const bad = await signed(env, dev, 'POST', '/v1/profile', { deviceKey: dev.pub, turnstileToken: 'bad' });
  assert.deepEqual([bad.status, bad.json.error], [403, 'turnstile_failed']);

  siteverify = () => Response.json({ success: true });
  const ok = await signed(env, dev, 'POST', '/v1/profile', { deviceKey: dev.pub, turnstileToken: 'good' });
  assert.equal(ok.status, 200);
  assert.deepEqual(verifies, ['bad', 'good']);

  // A device that passed once is not asked again.
  assert.equal((await signed(env, dev, 'POST', '/v1/profile', { deviceKey: dev.pub })).status, 200);
  assert.equal(verifies.length, 2);
});

test('with a Turnstile secret, an unreachable or hung siteverify refuses rather than lets through', async () => {
  const env = makeEnv(GATED);
  const dev = await newDevice();
  siteverify = () => new Response('down', { status: 500 });
  assert.equal((await signed(env, dev, 'POST', '/v1/profile', { deviceKey: dev.pub, turnstileToken: 't' })).status, 503);
  siteverify = () => {
    throw new Error('network');
  };
  assert.equal((await signed(env, dev, 'POST', '/v1/profile', { deviceKey: dev.pub, turnstileToken: 't' })).status, 503);
});

test('with a Turnstile secret, emailing a code needs a passed token and sends nothing without one', async () => {
  const env = makeEnv(GATED);
  const dev = await newDevice();
  const none = await signed(env, dev, 'POST', '/v1/email/start', { email: 'a@example.com', deviceKey: dev.pub });
  assert.deepEqual([none.status, none.json.error], [400, 'turnstile_required']);
  assert.equal(mail, 0);
  const ok = await signed(env, dev, 'POST', '/v1/email/start', { email: 'a@example.com', deviceKey: dev.pub, turnstileToken: 'good' });
  assert.equal(ok.status, 200);
  assert.equal(mail, 1);
});

test('without a Turnstile secret nothing is checked and no token is asked for', async () => {
  const env = makeEnv({ GUEST_ADVENTURES: '3' });
  const dev = await newDevice();
  assert.equal((await signed(env, dev, 'POST', '/v1/profile', { deviceKey: dev.pub })).status, 200);
  assert.equal((await signed(env, dev, 'POST', '/v1/profile', { deviceKey: dev.pub, turnstileToken: 'ignored' })).status, 200);
  assert.deepEqual(verifies, []);
});

const SEATS = { ALPHA_OPEN_SEATS: '5', ALPHA_ENDS: '2999-01-01', ALPHA_ACCOUNT_DAILY_CAP_USD: '100' };

async function takeSeat(env: Env, accountId: string, pass: boolean) {
  const { dev, token } = await session(accountId);
  if (pass) await env.DEVICES.get(env.DEVICES.idFromName(dev.pub)).fetch(new Request('https://devices.test/', { method: 'POST', body: JSON.stringify({ op: 'human', set: true }) }));
  const account = await signed(env, dev, 'GET', '/v1/account', undefined, { token });
  assert.equal(account.status, 200);
  return account.json.alpha === true;
}

test('with a Turnstile secret, an open alpha seat goes only to a device that passed it', async () => {
  const env = makeEnv({ ...GATED, ...SEATS });
  assert.equal(await takeSeat(env, 'acct-bot', false), false);
  assert.equal(await takeSeat(env, 'acct-human', true), true);
});

test('without a Turnstile secret, open alpha seats go to any signed-in account', async () => {
  const env = makeEnv(SEATS);
  assert.equal(await takeSeat(env, 'acct-any', false), true);
});
