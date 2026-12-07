/**
 * server/allowance tells a Tiamat account's apps, through the account server's event channel, when that account's
 * credits change: only for an account that has a stored Tiamat id, only when the balance moved, and never at the cost
 * of the change itself.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { DurableObjectNamespace, Env } from '../server/allowance/src/env.js';
import type { LedgerOp, LedgerReply } from '../server/allowance/src/ledger.js';
import { creditsToNano } from '../server/allowance/src/billing.js';
import { makeEnv } from './allowance-fakes.js';

interface Publish {
  object: string;
  path: string;
  method: string;
}

/** The account server's AccountEvents namespace as another Worker sees it: records what is posted to which object. */
function recorder(answer: (r: Request) => Promise<Response> = async () => new Response(null, { status: 204 })) {
  const seen: Publish[] = [];
  const events: DurableObjectNamespace = {
    idFromName: (name) => ({ toString: () => name }),
    get: (id) => ({
      fetch: async (r: Request) => {
        seen.push({ object: id.toString(), path: new URL(r.url).pathname, method: r.method });
        return answer(r);
      },
    }),
  };
  return { events, seen };
}

const ledger = async (env: Env, name: string, op: LedgerOp): Promise<LedgerReply> => {
  const stub = env.ACCOUNTS.get(env.ACCOUNTS.idFromName(name));
  return (await (await stub.fetch(new Request('https://do/', { method: 'POST', body: JSON.stringify(op) }))).json()) as LedgerReply;
};

const stored = (env: Env, name: string) => (env.ACCOUNTS as unknown as { storage(n: string): { map: Map<string, Record<string, unknown>> } }).storage(name).map.get('state');

const base = { adventures: 5, welcomed: true, runs: {}, day: '', spentTodayNano: 0, reservedNano: 0 };

test('a credit write publishes `credits` to the object named by the stored Tiamat id, not by the profile id', async () => {
  const { events, seen } = recorder();
  const env = makeEnv({ ACCOUNT_EVENTS: events });
  await ledger(env, 'profile-1', { op: 'account', welcome: 25 });
  assert.deepEqual(await ledger(env, 'profile-1', { op: 'tiamatId', id: 'acct-joe' }), { ok: true, adventures: 25 });
  assert.deepEqual(seen, [], 'storing the id moves no balance, so it publishes nothing');

  const r = await ledger(env, 'profile-1', { op: 'credit', nano: creditsToNano(100, 3) });
  assert.ok(r.ok && r.creditsNano === creditsToNano(100, 3));
  assert.deepEqual(seen, [{ object: 'acct-joe', path: '/publish/credits', method: 'POST' }]);
});

test('every kind of write that moves credits publishes: a paid turn settling, a promo, a purchase, a refund, a Lite month', async () => {
  const { events, seen } = recorder();
  const env = makeEnv({ ACCOUNT_EVENTS: events });
  const nano = creditsToNano(1000, 3);
  (env.ACCOUNTS as unknown as { storage(n: string): { map: Map<string, unknown> } }).storage('p').map.set('state', {
    ...base,
    tiamatId: 'acct-joe',
    paidNano: nano,
    reservedPaidNano: 1000,
    runs: { r1: { exp: Date.now() + 60_000, calls: 1, fallbackUsed: false, paid: { model: 'claude-haiku-5-5', effort: 'low' } } },
  });
  const now = Date.now();
  const steps: [string, LedgerOp][] = [
    ['settle', { op: 'settleTurn', runId: 'r1', reservedNano: 1000, actualNano: 500, paid: true, now }],
    ['promo', { op: 'promo', codeHash: 'h', now, bonusNano: creditsToNano(10, 3) }],
    ['credit', { op: 'credit', nano: 1000 }],
    ['lite', { op: 'lite', nano: creditsToNano(400, 3), buy: true, now }],
  ];
  for (const [what, op] of steps) {
    const before = seen.length;
    const r = await ledger(env, 'p', op);
    assert.ok(r.ok, `${what} was accepted`);
    assert.equal(seen.length, before + 1, `${what} publishes once`);
  }
  assert.ok(seen.every((s) => s.object === 'acct-joe' && s.path === '/publish/credits'));
});

test('an account with no stored Tiamat id publishes nothing, and its credit change still lands', async () => {
  const { events, seen } = recorder();
  const env = makeEnv({ ACCOUNT_EVENTS: events });
  await ledger(env, 'google-profile', { op: 'account', welcome: 25 });
  const r = await ledger(env, 'google-profile', { op: 'credit', nano: creditsToNano(100, 3) });
  assert.ok(r.ok && r.creditsNano === creditsToNano(100, 3));
  assert.deepEqual(seen, []);
});

test('a write that leaves the balance alone publishes nothing, even for an account with a Tiamat id', async () => {
  const { events, seen } = recorder();
  const env = makeEnv({ ACCOUNT_EVENTS: events });
  await ledger(env, 'p', { op: 'account', welcome: 25 });
  await ledger(env, 'p', { op: 'tiamatId', id: 'acct-joe' });
  await ledger(env, 'p', { op: 'credit', nano: 0 });
  await ledger(env, 'p', { op: 'peek' });
  await ledger(env, 'p', { op: 'account', welcome: 25 });
  await ledger(env, 'p', { op: 'dailyLimit', credits: 100, now: Date.now() });
  assert.deepEqual(seen, [], 'the controls above would publish if the check did not look at the balance');
  await ledger(env, 'p', { op: 'credit', nano: 1 });
  assert.equal(seen.length, 1);
});

test('a turn in flight holds credits without publishing; settling it does', async () => {
  const { events, seen } = recorder();
  const env = makeEnv({ ACCOUNT_EVENTS: events });
  const now = Date.now();
  (env.ACCOUNTS as unknown as { storage(n: string): { map: Map<string, unknown> } }).storage('p').map.set('state', {
    ...base,
    tiamatId: 'acct-joe',
    paidNano: creditsToNano(1000, 3),
    runs: { r1: { exp: now + 60_000, calls: 0, maxCalls: 31, fallbackUsed: false, paid: { model: 'claude-haiku-5-5', effort: 'low' } } },
  });
  const reserved = await ledger(env, 'p', { op: 'reserveTurn', runId: 'r1', fallback: false, inputTokens: 100, maxTokens: 100, now, dailyCapNano: 1e12, markup: 3, haikuOnly: false });
  assert.ok(reserved.ok && reserved.reserveNano);
  assert.deepEqual(seen, []);
  await ledger(env, 'p', { op: 'settleTurn', runId: 'r1', reservedNano: reserved.ok ? (reserved.reserveNano as number) : 0, actualNano: 1000, paid: true, now });
  assert.equal(seen.length, 1);
});

test('a failed publish never undoes the credit change: an error answer and a throw each leave it made', async () => {
  const answers: [string, (r: Request) => Promise<Response>][] = [
    ['an error answer', async () => new Response('boom', { status: 500 })],
    ['a throw', async () => Promise.reject(new Error('account server unreachable'))],
  ];
  const quiet = console.error;
  console.error = () => {};
  try {
    for (const [what, answer] of answers) {
      const { events, seen } = recorder(answer);
      const env = makeEnv({ ACCOUNT_EVENTS: events });
      await ledger(env, 'p', { op: 'account', welcome: 25 });
      await ledger(env, 'p', { op: 'tiamatId', id: 'acct-joe' });
      const r = await ledger(env, 'p', { op: 'credit', nano: creditsToNano(100, 3) });
      assert.equal(seen.length, 1, `${what}: the publish was tried`);
      assert.ok(r.ok && r.creditsNano === creditsToNano(100, 3), `${what}: the reply carries the new balance`);
      assert.equal(stored(env, 'p')?.paidNano, creditsToNano(100, 3), `${what}: the balance is stored`);
    }
  } finally {
    console.error = quiet;
  }
});

test('a server with no ACCOUNT_EVENTS binding changes credits as before', async () => {
  const env = makeEnv();
  await ledger(env, 'p', { op: 'account', welcome: 25 });
  await ledger(env, 'p', { op: 'tiamatId', id: 'acct-joe' });
  const r = await ledger(env, 'p', { op: 'credit', nano: 5 });
  assert.ok(r.ok && r.creditsNano === 5);
});

test('wrangler.toml binds the account server\'s AccountEvents by script name, with no other Worker bound the same way', () => {
  const toml = readFileSync(new URL('../server/allowance/wrangler.toml', import.meta.url), 'utf8');
  const blocks = toml.split('[[durable_objects.bindings]]').slice(1).map((b) => b.split(/^\[/m)[0] ?? '');
  const field = (block: string, key: string) => new RegExp(`^${key}\\s*=\\s*"([^"]*)"`, 'm').exec(block)?.[1];
  const events = blocks.find((b) => field(b, 'name') === 'ACCOUNT_EVENTS');
  assert.ok(events, 'a binding named ACCOUNT_EVENTS');
  assert.equal(field(events, 'class_name'), 'AccountEvents');
  assert.equal(field(events, 'script_name'), 'tiamat-account');
  // The reader finds script_name where there is one, and does not invent it for this server's own objects.
  const own = blocks.find((b) => field(b, 'name') === 'ACCOUNTS');
  assert.equal(field(own ?? '', 'class_name'), 'AccountLedger');
  assert.equal(field(own ?? '', 'script_name'), undefined);
  assert.equal(blocks.filter((b) => field(b, 'script_name') !== undefined).length, 1);
});
