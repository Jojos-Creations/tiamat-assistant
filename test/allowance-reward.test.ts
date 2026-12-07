/**
 * The reward ad's roll: the server rolls a die for 1-6 free adventures, once every REWARD_ROLL_DAYS, for a signed-in
 * account that sees ads; GET /v1/account says when the next roll opens; the app's client turns refusals into sentences.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { createAllowanceClient } from '../main/electron/allowance-client.js';
import { rollReward } from '../main/electron/allowance-reward.js';
import worker from '../server/allowance/src/worker.js';
import { mintSession } from '../server/allowance/src/auth.js';
import type { Env } from '../server/allowance/src/env.js';
import { nextRollAt, REWARD_FACES, rewardRollMs, rollFace } from '../server/allowance/src/rewards.js';
import { makeEnv, SECRET } from './allowance-fakes.js';

const DAY = 86_400_000;

async function person(env: Env, account: string) {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const pub = publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('base64url');
  const fetchImpl = ((u: RequestInfo | URL, init?: RequestInit) => worker.fetch(new Request(String(u), init), env)) as typeof fetch;
  const opts = { baseUrl: 'https://allowance.test', sessionToken: await mintSession(SECRET, account, pub, 3600), deviceKey: privateKey, fetchImpl };
  return { client: createAllowanceClient(opts), roll: () => rollReward(opts) };
}

type Stored = { adventures: number; rolledAt?: number; guest?: boolean; packAdsOffUntil?: number };
const storage = (env: Env, account: string) =>
  (env.ACCOUNTS as unknown as { storage(n: string): { get<T>(k: string): Promise<T | undefined>; put(k: string, v: unknown): Promise<void> } }).storage(account);
const ledger = async (env: Env, account: string) => (await storage(env, account).get<Stored>('state'))!;
const patch = async (env: Env, account: string, change: Partial<Stored>) => storage(env, account).put('state', { ...(await ledger(env, account)), ...change });

test('R1 the die is fair and never shows less than one', () => {
  const seen = new Map<number, number>();
  for (let i = 0; i < 6_000; i++) {
    const f = rollFace();
    seen.set(f, (seen.get(f) ?? 0) + 1);
  }
  assert.deepEqual([...seen.keys()].sort(), [1, 2, 3, 4, 5, 6]);
  for (const [, n] of seen) assert.ok(n > 800 && n < 1200, `each face near 1,000 of 6,000, got ${n}`);
  assert.equal(REWARD_FACES, 6);
  assert.equal(rewardRollMs('30'), 30 * DAY);
  for (const off of [undefined, '', '0', '-1', '1.5']) assert.equal(rewardRollMs(off), 0, String(off));
  assert.equal(nextRollAt(undefined, 30 * DAY, 5), 5, 'never rolled: now');
  assert.equal(nextRollAt(10, 30 * DAY, 20), 10 + 30 * DAY);
});

test('R1b bytes past the last whole set of six are thrown away, not folded onto the low faces', () => {
  const real = crypto.getRandomValues.bind(crypto);
  const bytes = [255, 252, 7];
  let calls = 0;
  crypto.getRandomValues = (<T extends ArrayBufferView | null>(a: T): T => {
    (a as unknown as Uint8Array)[0] = bytes[calls++]!;
    return a;
  }) as typeof crypto.getRandomValues;
  try {
    assert.equal(rollFace(), 2, '7 % 6 + 1');
    assert.equal(calls, 3, '255 and 252 were rolled again');
  } finally {
    crypto.getRandomValues = real;
  }
});

test('R2 a roll adds its face to the account once a period, and the account says when the next one opens', async () => {
  const env = makeEnv({ REWARD_ROLL_DAYS: '30' });
  const p = await person(env, 'roller');
  const before = await p.client.account();
  assert.ok(before.rewardRollAt && Date.parse(before.rewardRollAt) <= Date.now(), 'a first roll is open now');
  const r = await p.roll();
  assert.ok(r.rolled >= 1 && r.rolled <= 6);
  assert.equal(r.adventuresLeft, (before.adventuresLeft ?? 0) + r.rolled, 'the face is added');
  assert.equal((await ledger(env, 'roller')).adventures, r.adventuresLeft);
  await assert.rejects(p.roll(), /already rolled this month/);
  assert.equal((await ledger(env, 'roller')).adventures, r.adventuresLeft, 'a refused roll adds nothing');
  const next = Date.parse((await p.client.account()).rewardRollAt ?? '');
  assert.ok(Math.abs(next - (Date.now() + 30 * DAY)) < 60_000, 'the next roll opens 30 days on');
  await patch(env, 'roller', { rolledAt: Date.now() - 30 * DAY - 1 });
  const again = await p.roll();
  assert.equal(again.adventuresLeft, r.adventuresLeft + again.rolled, 'control: a period later it rolls again');
});

test('R3 off by default, for a guest, and for an account whose ads are off', async () => {
  const off = makeEnv();
  const a = await person(off, 'no-rewards');
  assert.equal((await a.client.account()).rewardRollAt, undefined, 'unset: no reward ad');
  await assert.rejects(a.roll(), /not on offer/);

  const env = makeEnv({ REWARD_ROLL_DAYS: '30' });
  const g = await person(env, 'guesty');
  await g.client.account();
  await patch(env, 'guesty', { guest: true });
  assert.equal((await g.client.account()).rewardRollAt, undefined);
  await assert.rejects(g.roll(), /Sign in/);

  const q = await person(env, 'quiet');
  await q.client.account();
  await patch(env, 'quiet', { packAdsOffUntil: Date.now() + DAY });
  assert.equal((await q.client.account()).rewardRollAt, undefined, 'no ads, no reward ad');
  await assert.rejects(q.roll(), /ads, and yours are off/);
  assert.equal((await ledger(env, 'quiet')).rolledAt, undefined);
});
