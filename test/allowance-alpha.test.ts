/**
 * The alpha: invite codes, runs that spend no adventure under the alpha's own daily cap, and the daily usage rows the
 * alpha is measured by.
 */

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../server/allowance/src/worker.js';
import { b64url, hmacHex, mintSession, sha256Hex, signingString } from '../server/allowance/src/auth.js';
import type { Env } from '../server/allowance/src/env.js';
import { INVITE_TRIES_PER_DAY } from '../server/allowance/src/invites.js';
import { makeEnv, SECRET, STATS_HASH_SECRET } from './allowance-fakes.js';

const STATS_TOKEN = 'stats-token-that-is-long-enough-0123456789';
const ALPHA = { ALPHA_INVITE_CODES: 'tester-one, tester-two', ALPHA_ENDS: '2999-01-01', ALPHA_ACCOUNT_DAILY_CAP_USD: '100', STATS_TOKEN };

interface Device {
  token: string;
  priv: CryptoKey;
}

async function device(accountId: string): Promise<Device> {
  const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  const pub = b64url(await crypto.subtle.exportKey('raw', pair.publicKey));
  return { token: await mintSession(SECRET, accountId, pub, 3600), priv: pair.privateKey };
}

async function send(env: Env, dev: Device, method: string, path: string, body?: unknown) {
  const bytes = new TextEncoder().encode(body === undefined ? '' : JSON.stringify(body));
  const time = String(Date.now());
  const nonce = crypto.randomUUID();
  const sig = await crypto.subtle.sign({ name: 'Ed25519' }, dev.priv, new TextEncoder().encode(signingString(method, path, time, nonce, await sha256Hex(bytes))));
  const req = new Request(`https://allowance.test${path}`, {
    method,
    headers: { authorization: `Bearer ${dev.token}`, 'x-sb-time': time, 'x-sb-nonce': nonce, 'x-sb-signature': b64url(sig) },
    ...(method === 'GET' ? {} : { body: bytes }),
  });
  const res = await worker.fetch(req, env);
  return { status: res.status, json: JSON.parse(await res.text()) as Record<string, unknown> };
}

async function readUsage(env: Env): Promise<Record<string, { runs: number; nano: number; alpha?: boolean }>> {
  const day = new Date().toISOString().slice(0, 10);
  const res = await worker.fetch(new Request(`https://allowance.test/v1/stats/usage?day=${day}`, { headers: { authorization: `Bearer ${STATS_TOKEN}` } }), env);
  assert.equal(res.status, 200);
  return ((await res.json()) as { usage: Record<string, { runs: number; nano: number; alpha?: boolean }> }).usage;
}

const TURN = {
  goal: 'Find the opening hours',
  digest: { url: 'https://example.com/', title: 'Example', excerpt: 'A page.', elements: [{ ref: 'r1', role: 'link', name: 'Hours', visible: true, enabled: true }] },
  history: [],
};

const realFetch = globalThis.fetch;
const realLog = console.log;
beforeEach(() => {
  console.log = () => {};
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        type: 'message',
        stop_reason: 'tool_use',
        content: [{ type: 'tool_use', input: { type: 'click', ref: 'r1' } }],
        usage: { input_tokens: 4_000, output_tokens: 300 },
      }),
      { status: 200 },
    )) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  console.log = realLog;
});

test('an alpha account spends no adventures, and its use lands in the day\'s usage rows', async () => {
  const env = makeEnv(ALPHA);
  const dev = await device('alpha1');
  const joined = await send(env, dev, 'POST', '/v1/alpha', { code: 'tester-one' });
  assert.equal(joined.status, 200, JSON.stringify(joined.json));
  assert.equal((await send(env, dev, 'GET', '/v1/account')).json.alpha, true);

  for (let i = 0; i < 3; i++) {
    const run = await send(env, dev, 'POST', '/v1/runs', {});
    assert.equal(run.status, 200);
    assert.equal(run.json.adventuresLeft, 25);
    assert.equal(run.json.alpha, true);
    assert.equal((await send(env, dev, 'POST', '/v1/turns', { runId: run.json.runId, fallback: false, turn: TURN })).status, 200);
  }

  const rows = Object.values(await readUsage(env));
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.runs, 3);
  assert.ok(rows[0]!.nano > 0);
  assert.equal(rows[0]!.alpha, true);
  // The row is named by a keyed hash: not the account id, and not a hash anyone could compute from it.
  const keys = Object.keys(await readUsage(env));
  assert.ok(!keys.includes('alpha1'));
  const plain = await sha256Hex(new TextEncoder().encode('alpha1'));
  assert.ok(!keys.some((k) => plain.startsWith(k)));
  assert.deepEqual(keys, [(await hmacHex(STATS_HASH_SECRET, 'alpha1')).slice(0, 16)]);
});

test('without the stats hash secret, no usage row is written and none can be read', async () => {
  const env = makeEnv({ ...ALPHA, STATS_HASH_SECRET: undefined });
  const dev = await device('unkeyed');
  const run = await send(env, dev, 'POST', '/v1/runs', {});
  assert.equal(run.status, 200);
  assert.equal((await send(env, dev, 'POST', '/v1/turns', { runId: run.json.runId, fallback: false, turn: TURN })).status, 200);
  const day = new Date().toISOString().slice(0, 10);
  const res = await worker.fetch(new Request(`https://allowance.test/v1/stats/usage?day=${day}`, { headers: { authorization: `Bearer ${STATS_TOKEN}` } }), env);
  assert.equal(res.status, 503);
  assert.equal(((await res.json()) as { error: string }).error, 'stats_hash_secret_unset');
  assert.equal((env.STATS as unknown as { storage(n: string): { map: Map<string, unknown> } }).storage(`usage:${day}`).map.size, 0);
});

test('an account outside the alpha still spends adventures and is counted without the alpha mark', async () => {
  const env = makeEnv(ALPHA);
  const dev = await device('plain1');
  const run = await send(env, dev, 'POST', '/v1/runs', {});
  assert.equal(run.json.adventuresLeft, 24);
  assert.equal(run.json.alpha, undefined);
  const rows = Object.values(await readUsage(env));
  assert.deepEqual(rows, [{ runs: 1, nano: 0 }]);
});

test('an invite code lets in one account, and a code that is not on the list lets in none', async () => {
  const env = makeEnv(ALPHA);
  const first = await device('first');
  const second = await device('second');
  assert.equal((await send(env, first, 'POST', '/v1/alpha', { code: 'tester-two' })).status, 200);
  // A retry from the same account still works, so a dropped reply does not lock its owner out.
  assert.equal((await send(env, first, 'POST', '/v1/alpha', { code: 'tester-two' })).status, 200);
  // A used code and a wrong one get the same answer, so a guesser cannot tell them apart.
  const taken = await send(env, second, 'POST', '/v1/alpha', { code: 'tester-two' });
  assert.equal(taken.status, 403);
  assert.equal(taken.json.error, 'bad_invite');
  const made = await send(env, second, 'POST', '/v1/alpha', { code: 'tester-three' });
  assert.equal(made.status, 403);
  assert.equal(made.json.error, 'bad_invite');
  assert.equal((await send(env, second, 'POST', '/v1/runs', {})).json.adventuresLeft, 24);
});

test('an account gets only a few wrong codes a day, used ones included, and a right one still counts none', async () => {
  const env = makeEnv(ALPHA);
  const holder = await device('holder');
  assert.equal((await send(env, holder, 'POST', '/v1/alpha', { code: 'tester-one' })).status, 200);
  const guesser = await device('guesser');
  assert.equal((await send(env, guesser, 'POST', '/v1/alpha', { code: 'tester-one' })).json.error, 'bad_invite');
  for (let i = 0; i < INVITE_TRIES_PER_DAY - 1; i++) assert.equal((await send(env, guesser, 'POST', '/v1/alpha', { code: `guess-${i}` })).json.error, 'bad_invite');
  const stopped = await send(env, guesser, 'POST', '/v1/alpha', { code: 'tester-two' });
  assert.equal(stopped.status, 429);
  assert.equal(stopped.json.error, 'too_many_invite_tries');
  assert.equal((await send(env, guesser, 'GET', '/v1/account')).json.alpha, undefined);

  const careful = await device('careful');
  for (let i = 0; i < INVITE_TRIES_PER_DAY - 1; i++) assert.equal((await send(env, careful, 'POST', '/v1/alpha', { code: `guess-${i}` })).status, 403);
  assert.equal((await send(env, careful, 'POST', '/v1/alpha', { code: 'tester-two' })).status, 200);
});

test('the invite list may hold sha256 hashes instead of codes', async () => {
  const hex = await sha256Hex(new TextEncoder().encode('tester-one'));
  const hashed = `sha256:${hex}`;
  const env = makeEnv({ ...ALPHA, ALPHA_INVITE_CODES: `sha256:${hex.toUpperCase()}, tester-two` });
  assert.equal((await send(env, await device('h1'), 'POST', '/v1/alpha', { code: ' tester-one ' })).status, 200);
  assert.equal((await send(env, await device('h2'), 'POST', '/v1/alpha', { code: 'tester-two' })).status, 200);
  // The hash itself is not a code.
  assert.equal((await send(env, await device('h3'), 'POST', '/v1/alpha', { code: hashed })).json.error, 'bad_invite');
});

test('a guest is sent to sign in before joining, and the code stays unclaimed', async () => {
  const env = makeEnv(ALPHA) as ReturnType<typeof makeEnv> & { ACCOUNTS: { storage(n: string): { map: Map<string, unknown> } } };
  env.ACCOUNTS.storage('guest1').map.set('state', { adventures: 3, welcomed: true, runs: {}, day: '', spentTodayNano: 0, reservedNano: 0, guest: true });
  const guest = await device('guest1');
  assert.equal((await send(env, guest, 'POST', '/v1/alpha', { code: 'tester-one' })).status, 402);
  assert.equal((await send(env, await device('member'), 'POST', '/v1/alpha', { code: 'tester-one' })).status, 200);
});

test('with no alpha day set, or once it has passed, nobody joins and runs spend adventures again', async () => {
  const none = makeEnv({ ...ALPHA, ALPHA_ENDS: '' });
  assert.equal((await send(none, await device('a'), 'POST', '/v1/alpha', { code: 'tester-one' })).json.error, 'no_alpha');

  const env = makeEnv(ALPHA);
  const dev = await device('late');
  assert.equal((await send(env, dev, 'POST', '/v1/alpha', { code: 'tester-one' })).status, 200);
  env.ALPHA_ENDS = '2000-01-01';
  const run = await send(env, dev, 'POST', '/v1/runs', {});
  assert.equal(run.json.adventuresLeft, 24);
  assert.equal((await send(env, dev, 'GET', '/v1/account')).json.alpha, undefined);
});

test('an alpha run is held to the alpha daily cap instead of the account cap', async () => {
  const env = makeEnv({ ...ALPHA, ACCOUNT_DAILY_CAP_USD: '0.000001' });
  const alpha = await device('capped-alpha');
  const plain = await device('capped-plain');
  await send(env, alpha, 'POST', '/v1/alpha', { code: 'tester-one' });
  const a = await send(env, alpha, 'POST', '/v1/runs', {});
  assert.equal((await send(env, alpha, 'POST', '/v1/turns', { runId: a.json.runId, fallback: false, turn: TURN })).status, 200);
  const p = await send(env, plain, 'POST', '/v1/runs', {});
  const refused = await send(env, plain, 'POST', '/v1/turns', { runId: p.json.runId, fallback: false, turn: TURN });
  assert.equal(refused.status, 403);
  assert.equal(refused.json.error, 'account_daily_cap');

  const tight = makeEnv({ ...ALPHA, ALPHA_ACCOUNT_DAILY_CAP_USD: '0.000001' });
  const dev = await device('tight');
  await send(tight, dev, 'POST', '/v1/alpha', { code: 'tester-two' });
  const run = await send(tight, dev, 'POST', '/v1/runs', {});
  assert.equal((await send(tight, dev, 'POST', '/v1/turns', { runId: run.json.runId, fallback: false, turn: TURN })).json.error, 'account_daily_cap');
});

test('usage rows are read only with the stats token', async () => {
  const env = makeEnv(ALPHA);
  const res = await worker.fetch(new Request('https://allowance.test/v1/stats/usage', { headers: { authorization: 'Bearer wrong' } }), env);
  assert.equal(res.status, 401);
});

test('a usage write that fails does not fail the run or the turn', async () => {
  const env = makeEnv(ALPHA);
  env.STATS = { idFromName: (n: string) => ({ toString: () => n }), get: () => ({ fetch: async () => { throw new Error('stats down'); } }) };
  const dev = await device('steady');
  const run = await send(env, dev, 'POST', '/v1/runs', {});
  assert.equal(run.status, 200);
  assert.equal((await send(env, dev, 'POST', '/v1/turns', { runId: run.json.runId, fallback: false, turn: TURN })).status, 200);
});

test('open seats let the first signed-in accounts in with no code, one seat each, and then stop', async () => {
  const env = makeEnv({ ...ALPHA, ALPHA_OPEN_SEATS: '2' });
  const [a, b, c] = await Promise.all(['open-a', 'open-b', 'open-c'].map((id) => device(id)));
  assert.equal((await send(env, a, 'GET', '/v1/account')).json.alpha, true);
  assert.equal((await send(env, a, 'GET', '/v1/account')).json.alpha, true, 'asking again does not take a second seat');
  const run = await send(env, b, 'POST', '/v1/runs', {});
  assert.equal(run.json.alpha, true, 'a first run takes a seat and already counts as alpha');
  assert.equal(run.json.adventuresLeft, 25);
  assert.equal((await send(env, c, 'GET', '/v1/account')).json.alpha, undefined, 'the third account finds the seats full');
  assert.equal((await send(env, c, 'POST', '/v1/runs', {})).json.adventuresLeft, 24);
  assert.equal((await send(env, c, 'POST', '/v1/alpha', { code: 'tester-one' })).status, 200, 'a code still lets in once seats are full');
  assert.equal((await send(env, c, 'GET', '/v1/account')).json.alpha, true);
});

test('a guest takes no open seat', async () => {
  const env = makeEnv({ ...ALPHA, ALPHA_OPEN_SEATS: '1' });
  env.ACCOUNTS.storage('guest-open').map.set('state', { adventures: 3, welcomed: true, runs: {}, day: '', spentTodayNano: 0, reservedNano: 0, guest: true });
  const guest = await device('guest-open');
  assert.equal((await send(env, guest, 'GET', '/v1/account')).json.alpha, undefined);
  assert.equal((await send(env, await device('after-guest'), 'GET', '/v1/account')).json.alpha, true, 'the seat is still free');
});

test('with no open seats set, or once the alpha has ended, nobody joins without a code', async () => {
  for (const over of [{}, { ALPHA_OPEN_SEATS: '0' }, { ALPHA_OPEN_SEATS: '5', ALPHA_ENDS: '2000-01-01' }]) {
    const env = makeEnv({ ...ALPHA, ...over });
    assert.equal((await send(env, await device('no-seat'), 'GET', '/v1/account')).json.alpha, undefined, JSON.stringify(over));
  }
});
