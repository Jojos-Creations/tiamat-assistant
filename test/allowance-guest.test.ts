/** server/allowance guest profiles: a few adventures before signing in, and signing in keeps the profile. */

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../server/allowance/src/worker.js';
import { b64url, sha256Hex, signingString } from '../server/allowance/src/auth.js';
import { GUEST_PROFILES_PER_IP_PER_DAY } from '../server/allowance/src/devices.js';
import type { Env } from '../server/allowance/src/env.js';
import { makeEnv } from './allowance-fakes.js';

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

const guest = (env: Env, dev: Dev, ip?: string) => signed(env, dev, 'POST', '/v1/profile', { deviceKey: dev.pub }, { ip });

const TURN = {
  goal: 'Find the opening hours',
  digest: { url: 'https://example.com/', title: 'Example', excerpt: 'A page.', elements: [{ ref: 'r1', role: 'link', name: 'Hours', visible: true, enabled: true }] },
  history: [],
};

const realFetch = globalThis.fetch;
let mail: string[] = [];
let anthropicCalls = 0;

beforeEach(() => {
  mail = [];
  anthropicCalls = 0;
  globalThis.fetch = (async (u: RequestInfo | URL, init?: RequestInit) => {
    const url = String(u);
    if (url === 'https://resend.test/emails') {
      mail.push(JSON.parse(String(init?.body)).text);
      return Response.json({ id: 'mail' });
    }
    if (url.startsWith('https://anthropic.test/')) {
      anthropicCalls += 1;
      return Response.json({
        type: 'message',
        stop_reason: 'tool_use',
        content: [{ type: 'tool_use', input: { type: 'click', ref: 'r1' } }],
        usage: { input_tokens: 4_000, output_tokens: 300 },
      });
    }
    throw new Error(`unexpected fetch ${url}`);
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Signs in with an emailed code, sending `token` (a session this device holds) along when given. */
async function emailSignIn(env: Env, dev: Dev, email: string, token?: string) {
  // Forget the address's last code, so a test may sign in again without waiting out the resend limit.
  (env.PENDING as unknown as { storage(n: string): { map: Map<string, unknown> } }).storage(`email:${await sha256Hex(new TextEncoder().encode(email))}`).map.clear();
  assert.equal((await signed(env, dev, 'POST', '/v1/email/start', { email, deviceKey: dev.pub })).status, 200);
  const code = /\b(\d{6})\b/.exec(mail.at(-1)!)![1]!;
  return signed(env, dev, 'POST', '/v1/session', { provider: 'email', email, code, deviceKey: dev.pub }, { token });
}

async function runAdventure(env: Env, dev: Dev, token: string) {
  return signed(env, dev, 'POST', '/v1/runs', {}, { token });
}

const guestEnv = (over: Partial<Env> = {}) => makeEnv({ GUEST_ADVENTURES: '3', GUEST_DAILY_CAP_USD: '1', ...over });

test('a device gets a guest profile with the guest adventures, once', async () => {
  const env = guestEnv();
  const dev = await newDevice();
  const first = await guest(env, dev);
  assert.equal(first.status, 200);
  assert.equal(first.json.guest, true);
  assert.equal(first.json.adventuresLeft, 3);
  assert.match(String(first.json.profileId), /^[A-Za-z0-9_-]{22}$/);
  const token = String(first.json.token);
  assert.deepEqual((await signed(env, dev, 'GET', '/v1/account', undefined, { token })).json, { adventuresLeft: 3, guest: true, paid: false, credits: 0, bonusCredits: 0 });

  assert.equal((await runAdventure(env, dev, token)).status, 200);
  // Asking again, from any address, is the same profile with what it had left, not a new grant.
  const again = await guest(env, dev, '198.51.100.9');
  assert.equal(again.status, 200);
  assert.equal(again.json.profileId, first.json.profileId);
  assert.equal(again.json.adventuresLeft, 2);
});

test('two guest requests at once from one device share one profile', async () => {
  const env = guestEnv();
  const dev = await newDevice();
  const [a, b] = await Promise.all([guest(env, dev), guest(env, dev)]);
  assert.equal(a.status, 200);
  assert.equal(a.json.profileId, b.json.profileId);
});

test('an unsigned or wrongly signed guest request gets no profile', async () => {
  const env = guestEnv();
  const dev = await newDevice();
  const other = await newDevice();
  assert.equal((await signed(env, other, 'POST', '/v1/profile', { deviceKey: dev.pub })).status, 401);
  assert.equal((await signed(env, dev, 'POST', '/v1/profile', { deviceKey: dev.pub, extra: 'x' })).status, 400);
});

test('one internet address starts only a few new guest profiles a day', async () => {
  const env = guestEnv();
  for (let i = 0; i < GUEST_PROFILES_PER_IP_PER_DAY; i++) assert.equal((await guest(env, await newDevice())).status, 200);
  const refused = await guest(env, await newDevice());
  assert.equal(refused.status, 429);
  assert.equal(refused.json.error, 'too_many_guests');
  assert.equal((await guest(env, await newDevice(), '198.51.100.9')).status, 200);
});

test('a guest that runs out is asked to sign in; a signed-in account that runs out is not', async () => {
  const env = guestEnv({ GUEST_ADVENTURES: '1', WELCOME_ADVENTURES: '1' });
  const dev = await newDevice();
  const token = String((await guest(env, dev)).json.token);
  assert.equal((await runAdventure(env, dev, token)).status, 200);
  const out = await runAdventure(env, dev, token);
  assert.equal(out.status, 402);
  assert.equal(out.json.error, 'sign_in_required');

  const member = await newDevice();
  const session = await emailSignIn(env, member, 'member@example.com');
  const memberToken = String(session.json.token);
  assert.equal((await runAdventure(env, member, memberToken)).status, 200);
  const used = await runAdventure(env, member, memberToken);
  assert.equal(used.status, 403);
  assert.equal(used.json.error, 'allowance_used');
});

test("guests share only their part of the day's pool, and only guests are stopped by it", async () => {
  const env = guestEnv({ GUEST_DAILY_CAP_USD: '0.000001' });
  const dev = await newDevice();
  const token = String((await guest(env, dev)).json.token);
  const run = await runAdventure(env, dev, token);
  const refused = await signed(env, dev, 'POST', '/v1/turns', { runId: run.json.runId, fallback: false, turn: TURN }, { token });
  assert.equal(refused.status, 402);
  assert.equal(refused.json.error, 'sign_in_required');
  assert.equal(anthropicCalls, 0);

  const member = await newDevice();
  const memberToken = String((await emailSignIn(env, member, 'member@example.com')).json.token);
  const memberRun = await runAdventure(env, member, memberToken);
  const okTurn = await signed(env, member, 'POST', '/v1/turns', { runId: memberRun.json.runId, fallback: false, turn: TURN }, { token: memberToken });
  assert.equal(okTurn.status, 200);
  assert.equal(anthropicCalls, 1);
});

test("a guest's spending is counted in the guests' share and released to the billed cost", async () => {
  const env = guestEnv();
  const dev = await newDevice();
  const token = String((await guest(env, dev)).json.token);
  const run = await runAdventure(env, dev, token);
  assert.equal((await signed(env, dev, 'POST', '/v1/turns', { runId: run.json.runId, fallback: false, turn: TURN }, { token })).status, 200);
  const s = env.BUDGET.storage('global').map.get('state') as { spentNano: number; guestSpentNano: number; guestReservedNano: number };
  assert.ok(s.guestSpentNano > 0);
  assert.equal(s.guestSpentNano, s.spentNano);
  assert.equal(s.guestReservedNano, 0);
});

test('signing in from a guest keeps its profile and adds the welcome once', async () => {
  const env = guestEnv();
  const dev = await newDevice();
  const g = await guest(env, dev);
  const token = String(g.json.token);
  assert.equal((await runAdventure(env, dev, token)).status, 200);

  const s = await emailSignIn(env, dev, 'joe@example.com', token);
  assert.equal(s.status, 200);
  assert.equal(s.json.profileId, g.json.profileId);
  assert.equal(s.json.guest, false);
  assert.equal(s.json.adventuresLeft, 2 + 25);
  const signedInToken = String(s.json.token);
  assert.deepEqual((await signed(env, dev, 'GET', '/v1/account', undefined, { token: signedInToken })).json, { adventuresLeft: 27, guest: false, paid: false, credits: 0, bonusCredits: 0 });

  // Signing in again, with or without the session, is the same profile and no second welcome.
  assert.equal((await emailSignIn(env, dev, 'joe@example.com', signedInToken)).json.adventuresLeft, 27);
  const plain = await emailSignIn(env, dev, 'joe@example.com');
  assert.equal(plain.json.profileId, g.json.profileId);
  assert.equal(plain.json.adventuresLeft, 27);

  // Signed out, the device cannot reopen the profile as a guest.
  const reopened = await guest(env, dev);
  assert.equal(reopened.status, 402);
  assert.equal(reopened.json.error, 'sign_in_required');
});

test('the same account on another device follows the profile it was made from', async () => {
  const env = guestEnv();
  const home = await newDevice();
  const g = await guest(env, home);
  const s = await emailSignIn(env, home, 'joe@example.com', String(g.json.token));
  assert.equal(s.json.adventuresLeft, 28);

  // A second machine, already a guest with its own adventures, signs in to the existing account.
  const laptop = await newDevice();
  const lg = await guest(env, laptop, '198.51.100.9');
  const there = await emailSignIn(env, laptop, 'joe@example.com', String(lg.json.token));
  assert.equal(there.json.profileId, g.json.profileId);
  assert.equal(there.json.adventuresLeft, 28);
});

test("a session from another device does not attach a sign-in to that device's profile", async () => {
  const env = guestEnv();
  const victim = await newDevice();
  const stolen = String((await guest(env, victim)).json.token);
  const thief = await newDevice();
  const s = await emailSignIn(env, thief, 'thief@example.com', stolen);
  assert.equal(s.status, 200);
  assert.notEqual(s.json.profileId, (await guest(env, victim)).json.profileId);
  assert.equal(s.json.adventuresLeft, 25);
});

test('with no guest adventures configured, a guest is asked to sign in at once', async () => {
  const env = makeEnv();
  const dev = await newDevice();
  const g = await guest(env, dev);
  assert.equal(g.status, 200);
  assert.equal(g.json.adventuresLeft, 0);
  assert.equal((await runAdventure(env, dev, String(g.json.token))).status, 402);
});

test('the retired profile, link and sync routes are not served', async () => {
  const env = guestEnv();
  const dev = await newDevice();
  const token = String((await guest(env, dev)).json.token);
  for (const path of ['/v1/link/offer', '/v1/profile/devices', '/v1/sync', '/v1/sync/pull', '/v1/profile/escrow', '/v1/profile/escrow/get']) {
    assert.equal((await signed(env, dev, 'POST', path, {}, { token })).status, 404, path);
  }
});
