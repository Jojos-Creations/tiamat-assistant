/**
 * Paying for the Assistant on the allowance server: Paddle purchases credit the ledger at the markup, a monthly plan's
 * included credits reset on each renewal, unfinished paid runs are given back within a monthly allowance, signed-in
 * free accounts are topped up each day or week, and paid spending has a daily ceiling.
 */

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../server/allowance/src/worker.js';
import { b64url, hmacHex, mintSession, sha256Hex, signingString } from '../server/allowance/src/auth.js';
import type { Env } from '../server/allowance/src/env.js';
import { makeEnv, SECRET } from './allowance-fakes.js';
import { costNano } from '../server/allowance/src/prices.js';
import { creditsToNano, nanoToCredits } from '../server/allowance/src/billing.js';

interface Device {
  account: string;
  token: string;
  priv: CryptoKey;
}

async function device(account: string): Promise<Device> {
  const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  const pub = b64url(await crypto.subtle.exportKey('raw', pair.publicKey));
  return { account, token: await mintSession(SECRET, account, pub, 3600), priv: pair.privateKey };
}

async function send(env: Env, dev: Device, method: string, path: string, body?: unknown, nonce: string = crypto.randomUUID()) {
  const bytes = new TextEncoder().encode(body === undefined ? '' : JSON.stringify(body));
  const time = String(Date.now());
  const sig = await crypto.subtle.sign({ name: 'Ed25519' }, dev.priv, new TextEncoder().encode(signingString(method, path, time, nonce, await sha256Hex(bytes))));
  const res = await worker.fetch(
    new Request(`https://allowance.test${path}`, {
      method,
      headers: { authorization: `Bearer ${dev.token}`, 'x-sb-time': time, 'x-sb-nonce': nonce, 'x-sb-signature': b64url(sig) },
      ...(method === 'GET' ? {} : { body: bytes }),
    }),
    env,
  );
  const text = await res.text();
  return { status: res.status, text, json: JSON.parse(text) as Record<string, unknown> };
}

const WEBHOOK_SECRET = 'pdl_ntfset_test_secret';

/** Delivers a Paddle event signed with `secret`, as Paddle would. */
async function deliver(env: Env, event: unknown, secret = WEBHOOK_SECRET) {
  const raw = JSON.stringify(event);
  const ts = String(Math.floor(Date.now() / 1000));
  const h1 = await hmacHex(secret, `${ts}:${raw}`);
  const res = await worker.fetch(
    new Request('https://allowance.test/v1/paddle', { method: 'POST', headers: { 'paddle-signature': `ts=${ts};h1=${h1}` }, body: raw }),
    env,
  );
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

type State = {
  adventures: number;
  paidNano?: number;
  bonusNano?: number;
  haikuUntil?: number;
  plan?: { periodEnd: number; canceled?: boolean };
  refillDay?: string;
  noRefill?: boolean;
};
const storage = (env: Env, account: string) =>
  (env.ACCOUNTS as unknown as { storage(n: string): { get<T>(k: string): Promise<T | undefined>; put(k: string, v: unknown): Promise<void> } }).storage(account);
const ledger = async (env: Env, account: string) => (await storage(env, account).get<State>('state'))!;

const CATALOG = JSON.stringify({
  pack10: { price: 'pri_pack10', credits: 1000 },
  pack: { price: 'pri_pack25', credits: 2500, maxQuantity: 4 },
  plan: { price: 'pri_plan', credits: 1500, plan: true },
  unpriced: { price: '', credits: 99 },
});

const billingEnv = (over: Partial<Env> = {}) =>
  makeEnv({
    PADDLE_CATALOG: CATALOG,
    PADDLE_WEBHOOK_SECRET: WEBHOOK_SECRET,
    PADDLE_API_KEY: 'pdl_sdbx_apikey_test',
    PADDLE_API_BASE: 'https://paddle.test',
    CHECKOUT_URL: 'https://allowance.test/checkout',
    CREDIT_MARKUP: '3',
    ...over,
  });

const completed = (id: string, account: string | null, items: { price: string; quantity?: number }[], extra: Record<string, unknown> = {}) => ({
  event_type: 'transaction.completed',
  data: {
    id,
    status: 'completed',
    custom_data: account ? { product: 'browser', allowance_account: account } : null,
    items: items.map((i) => ({ price: { id: i.price }, quantity: i.quantity ?? 1 })),
    details: { totals: { subtotal: '1000' } },
    ...extra,
  },
});

const TURN = {
  goal: 'Find the opening hours',
  digest: { url: 'https://example.com/', title: 'Example', excerpt: 'A page.', elements: [{ ref: 'r1', role: 'link', name: 'Hours', visible: true, enabled: true }] },
  history: [],
};
const USAGE = { input_tokens: 4_000, output_tokens: 300 };

let anthropic: Record<string, unknown>[] = [];
let paddle: { url: string; body: unknown }[] = [];
let paddleReply: (url: string) => unknown = () => ({ data: {} });
let nextType = 'click';
const realFetch = globalThis.fetch;
const realLog = console.log;

beforeEach(() => {
  anthropic = [];
  paddle = [];
  nextType = 'click';
  paddleReply = () => ({ data: {} });
  console.log = () => {};
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith('https://paddle.test')) {
      paddle.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      return new Response(JSON.stringify(paddleReply(url)), { status: 200 });
    }
    anthropic.push(JSON.parse(String(init?.body)));
    const body = { type: 'message', stop_reason: 'tool_use', content: [{ type: 'tool_use', input: { type: nextType, ref: 'r1' } }], usage: USAGE };
    return new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  console.log = realLog;
});

test('credits are cents of price: at 3x, a $10 pack (1,000 credits) buys $3.33 of model use, and the balance reads back as 1,000', () => {
  assert.equal(creditsToNano(1000, 3), 3_333_333_333);
  assert.equal(nanoToCredits(creditsToNano(1000, 3), 3), 1000, 'credits read back whole');
  assert.equal(nanoToCredits(creditsToNano(1000, 3) - 1, 3), 999, 'one nanodollar spent shows as a credit less, never more');
  assert.equal(creditsToNano(1000, 2), 5e9, 'the markup is a setting, not a constant');
});

test('a signed transaction for a pack credits that account once at the markup; a redelivery and a forged one credit nothing', async () => {
  const env = billingEnv();
  const dev = await device('buyer');
  await send(env, dev, 'GET', '/v1/account');
  const event = completed('txn_1', 'buyer', [{ price: 'pri_pack10' }]);
  assert.equal((await deliver(env, event)).status, 200);
  assert.equal((await ledger(env, 'buyer')).paidNano, creditsToNano(1000, 3));
  await deliver(env, event);
  assert.equal((await ledger(env, 'buyer')).paidNano, creditsToNano(1000, 3), 'Paddle delivers at least once; the second delivery adds nothing');
  const forged = await deliver(env, completed('txn_2', 'buyer', [{ price: 'pri_pack25' }]), 'not-the-secret');
  assert.equal(forged.status, 401);
  assert.equal((await ledger(env, 'buyer')).paidNano, creditsToNano(1000, 3));

  const acct = await send(env, dev, 'GET', '/v1/account');
  assert.deepEqual([acct.json.paid, acct.json.credits, acct.json.bonusCredits], [true, 1000, 0]);
});

test('a $25 pack bought four at a time credits four packs, and a quantity past the limit credits only the limit', async () => {
  const env = billingEnv();
  await deliver(env, completed('txn_q', 'bulk', [{ price: 'pri_pack25', quantity: 4 }]));
  assert.equal((await ledger(env, 'bulk')).paidNano, creditsToNano(10_000, 3));
  await deliver(env, completed('txn_q2', 'bulk2', [{ price: 'pri_pack25', quantity: 9 }]));
  assert.equal((await ledger(env, 'bulk2')).paidNano, creditsToNano(10_000, 3));
});

test('a transaction for a price not in the catalog, or with no account, credits nothing', async () => {
  const env = billingEnv();
  await deliver(env, completed('txn_3', 'buyer2', [{ price: 'pri_someone_elses' }]));
  await deliver(env, completed('txn_4', null, [{ price: 'pri_pack10' }]));
  assert.equal(await storage(env, 'buyer2').get('state'), undefined);
});

test('a refund takes back the refunded share of a transaction, once per adjustment, and never below zero', async () => {
  const env = billingEnv();
  await deliver(env, completed('txn_r', 'refunded', [{ price: 'pri_pack10' }]));
  paddleReply = () => ({ data: { id: 'txn_r', custom_data: { allowance_account: 'refunded' }, details: { totals: { subtotal: '1000' } } } });
  const half = { event_type: 'adjustment.updated', data: { id: 'adj_1', action: 'refund', status: 'approved', transaction_id: 'txn_r', totals: { subtotal: '500' } } };
  await deliver(env, half);
  await deliver(env, half);
  assert.equal((await ledger(env, 'refunded')).paidNano, creditsToNano(1000, 3) - Math.round(creditsToNano(1000, 3) / 2));
  await deliver(env, { ...half, data: { ...half.data, id: 'adj_2', totals: { subtotal: '1000' } } });
  assert.equal((await ledger(env, 'refunded')).paidNano, 0);
  // Pending adjustments change nothing.
  await deliver(env, completed('txn_r2', 'refunded', [{ price: 'pri_pack10' }]));
  await deliver(env, { event_type: 'adjustment.created', data: { ...half.data, id: 'adj_3', status: 'pending_approval', transaction_id: 'txn_r2' } });
  assert.equal((await ledger(env, 'refunded')).paidNano, creditsToNano(1000, 3));
});

test('POST /v1/checkout makes a Paddle transaction for a catalog item, tagged with the account; unknown and unpriced items are refused', async () => {
  const env = billingEnv();
  const dev = await device('shopper');
  await send(env, dev, 'GET', '/v1/account');
  paddleReply = () => ({ data: { id: 'txn_new', checkout: { url: 'https://allowance.test/checkout?_ptxn=txn_new' } } });
  const ok = await send(env, dev, 'POST', '/v1/checkout', { item: 'pack', quantity: 4 });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.json.url, 'https://allowance.test/checkout?_ptxn=txn_new');
  assert.deepEqual(paddle[0]!.body, {
    items: [{ price_id: 'pri_pack25', quantity: 4 }],
    custom_data: { product: 'browser', allowance_account: 'shopper' },
    checkout: { url: 'https://allowance.test/checkout' },
  });
  for (const q of [5, 0, 1.5, '2']) assert.equal((await send(env, dev, 'POST', '/v1/checkout', { item: 'pack', quantity: q })).status, 400, String(q));
  assert.equal((await send(env, dev, 'POST', '/v1/checkout', { item: 'pack10', quantity: 2 })).status, 400, 'a pack with no maxQuantity sells one');
  assert.equal((await send(env, dev, 'POST', '/v1/checkout', { item: 'unpriced' })).status, 400);
  assert.equal((await send(env, dev, 'POST', '/v1/checkout', { item: 'pack999' })).status, 400);
  assert.equal(paddle.length, 1);
});

test('a guest is sent to sign in before buying', async () => {
  const env = billingEnv();
  const dev = await device('guestbuyer');
  await storage(env, 'guestbuyer').put('state', { adventures: 3, welcomed: true, runs: {}, day: '', spentTodayNano: 0, reservedNano: 0, guest: true });
  const r = await send(env, dev, 'POST', '/v1/checkout', { item: 'pack10' });
  assert.equal(r.status, 402);
  assert.equal(paddle.length, 0);
});

test('the monthly plan: its credits never expire and pile up on renewal, Haiku runs use no adventure and skip the free pool, and cancel ends the perks', async () => {
  const env = billingEnv({ WELCOME_ADVENTURES: '5', DAILY_CAP_USD: '0.000001' });
  const dev = await device('member');
  await send(env, dev, 'GET', '/v1/account');
  const periodEnd = new Date(Date.now() + 30 * 86_400_000).toISOString();
  await deliver(env, completed('txn_p1', 'member', [{ price: 'pri_plan' }], { subscription_id: 'sub_1', billing_period: { ends_at: periodEnd } }));
  const acct = await send(env, dev, 'GET', '/v1/account');
  assert.deepEqual([acct.json.credits, acct.json.bonusCredits, (acct.json.plan as { renews: string }).renews], [1500, 0, periodEnd]);
  const full = creditsToNano(1500, 3);

  // Haiku on the plan: no adventure, no credits, and a free pool too small for any turn does not stop it.
  const haiku = await send(env, dev, 'POST', '/v1/runs', { model: 'claude-haiku-5-5' });
  assert.deepEqual([haiku.json.onPlan, haiku.json.paid, haiku.json.adventuresLeft], [true, false, 5]);
  const t = await send(env, dev, 'POST', '/v1/turns', { runId: haiku.json.runId, fallback: false, turn: TURN });
  assert.equal(t.status, 200, t.text);
  assert.equal((await ledger(env, 'member')).paidNano, full, 'a plan Haiku turn costs no credits');

  // Sonnet spends the plan's credits.
  const sonnet = await send(env, dev, 'POST', '/v1/runs', { model: 'claude-sonnet-5-5' });
  assert.equal(sonnet.json.paid, true);
  await send(env, dev, 'POST', '/v1/turns', { runId: sonnet.json.runId, fallback: false, turn: TURN });
  const spent = costNano('claude-sonnet-5-5', USAGE.input_tokens, USAGE.output_tokens);
  assert.equal((await ledger(env, 'member')).paidNano, full - spent);

  // The renewal (custom data comes from the subscription) adds its credits to what is left: nothing is lost.
  paddleReply = () => ({ data: { id: 'sub_1', custom_data: { allowance_account: 'member' } } });
  const nextEnd = new Date(Date.now() + 60 * 86_400_000).toISOString();
  await deliver(env, completed('txn_p2', null, [{ price: 'pri_plan' }], { subscription_id: 'sub_1', billing_period: { ends_at: nextEnd } }));
  assert.equal((await ledger(env, 'member')).paidNano, 2 * full - spent);
  assert.equal((await ledger(env, 'member')).plan!.periodEnd, Date.parse(nextEnd));

  // A canceled subscription ends the perks, but the credits stay: the next run with no choice spends them.
  await deliver(env, { event_type: 'subscription.canceled', data: { id: 'sub_1', status: 'canceled', custom_data: { allowance_account: 'member' } } });
  const after = await send(env, dev, 'GET', '/v1/account');
  assert.deepEqual([after.json.credits, after.json.plan], [nanoToCredits(2 * full - spent, 3), undefined]);
  const next = await send(env, dev, 'POST', '/v1/runs', {});
  assert.deepEqual([next.json.onPlan, next.json.paid, next.json.adventuresLeft], [undefined, true, 5]);
});

test('an older plan payment delivered late still adds its credits but never shortens the period', async () => {
  const env = billingEnv();
  const dev = await device('late');
  await send(env, dev, 'GET', '/v1/account');
  const later = new Date(Date.now() + 60 * 86_400_000).toISOString();
  const earlier = new Date(Date.now() + 30 * 86_400_000).toISOString();
  await deliver(env, completed('txn_new', 'late', [{ price: 'pri_plan' }], { subscription_id: 'sub_l', billing_period: { ends_at: later } }));
  await deliver(env, completed('txn_old', 'late', [{ price: 'pri_plan' }], { subscription_id: 'sub_l', billing_period: { ends_at: earlier } }));
  const state = await ledger(env, 'late');
  assert.deepEqual([state.paidNano, state.plan!.periodEnd], [2 * creditsToNano(1500, 3), Date.parse(later)]);
});

test('bonus credits from a promo sit on their own line, are spent first, never expire, and come back to their line', async () => {
  const env = billingEnv({ ADMIN_TOKEN: 'admin-token-for-tests-0123456789' });
  const dev = await device('bonused');
  await send(env, dev, 'GET', '/v1/account');
  await deliver(env, completed('txn_b', 'bonused', [{ price: 'pri_pack10' }]));
  const made = await worker.fetch(
    new Request('https://allowance.test/v1/admin/promos', {
      method: 'POST',
      headers: { authorization: 'Bearer admin-token-for-tests-0123456789' },
      body: JSON.stringify({ code: 'BONUS-5', bonusCredits: 500, redeemBy: '2999-01-01', maxUses: 10 }),
    }),
    env,
  );
  assert.equal(made.status, 200);
  const r = await send(env, dev, 'POST', '/v1/codes', { code: 'BONUS-5' });
  assert.deepEqual(r.json.promo, { bonusCredits: 500 });
  const acct = await send(env, dev, 'GET', '/v1/account');
  assert.deepEqual([acct.json.credits, acct.json.bonusCredits], [1500, 500]);

  nextType = 'stuck';
  const run = await send(env, dev, 'POST', '/v1/runs', { model: 'claude-sonnet-5-5' });
  await send(env, dev, 'POST', '/v1/turns', { runId: run.json.runId, fallback: false, turn: TURN });
  const spent = costNano('claude-sonnet-5-5', USAGE.input_tokens, USAGE.output_tokens);
  const mid = await ledger(env, 'bonused');
  assert.deepEqual([mid.bonusNano, mid.paidNano], [creditsToNano(500, 3) - spent, creditsToNano(1000, 3)], 'bonus first');
  await send(env, dev, 'POST', '/v1/runs/end', { runId: run.json.runId, finished: false });
  assert.deepEqual([(await ledger(env, 'bonused')).bonusNano, (await ledger(env, 'bonused')).paidNano], [creditsToNano(500, 3), creditsToNano(1000, 3)]);
});

test('a new promo is refused when the open promos could cost more than PROMO_COST_CAP_USD', async () => {
  const env = billingEnv({ ADMIN_TOKEN: 'admin-token-for-tests-0123456789', PROMO_COST_CAP_USD: '10' });
  const make = async (body: unknown) => {
    const res = await worker.fetch(
      new Request('https://allowance.test/v1/admin/promos', { method: 'POST', headers: { authorization: 'Bearer admin-token-for-tests-0123456789' }, body: JSON.stringify(body) }),
      env,
    );
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  };
  // 10 adventures at Haiku's $0.05 run limit is $0.50 a use; 300 bonus credits at 3x is $1 a use.
  const first = await make({ code: 'TEN-RUNS', adventures: 10, redeemBy: '2999-01-01', maxUses: 10 });
  assert.deepEqual(first.json, { created: 'TEN-RUNS', worstCaseUsd: 5 });
  const over = await make({ code: 'TOO-MUCH', bonusCredits: 300, redeemBy: '2999-01-01', maxUses: 6 });
  assert.deepEqual([over.status, over.json.error, over.json.worstCaseUsd, over.json.openWorstCaseUsd], [409, 'over_promo_cost_cap', 6, 5]);
  const fits = await make({ code: 'JUST-FITS', bonusCredits: 300, redeemBy: '2999-01-01', maxUses: 5 });
  assert.equal(fits.status, 200, JSON.stringify(fits.json));
  // A code past its last day no longer counts.
  assert.equal((await make({ code: 'OLD-PROMO', adventures: 1, redeemBy: '2020-01-01', maxUses: 1 })).status, 200);
  const list = await worker.fetch(new Request('https://allowance.test/v1/admin/promos', { headers: { authorization: 'Bearer admin-token-for-tests-0123456789' } }), env);
  const body = (await list.json()) as { openWorstCaseUsd: number; capUsd: number };
  assert.deepEqual([body.openWorstCaseUsd, body.capUsd], [10, 10]);
});

test('a plan Haiku run is held to the plan fair-use cap', async () => {
  const env = billingEnv({ PLAN_HAIKU_DAILY_USD: '0.0001' });
  const dev = await device('heavy');
  await send(env, dev, 'GET', '/v1/account');
  await deliver(env, completed('txn_h', 'heavy', [{ price: 'pri_plan' }], { subscription_id: 'sub_h', billing_period: { ends_at: new Date(Date.now() + 86_400_000).toISOString() } }));
  const run = await send(env, dev, 'POST', '/v1/runs', {});
  assert.equal(run.json.onPlan, true, run.text);
  const t = await send(env, dev, 'POST', '/v1/turns', { runId: run.json.runId, fallback: false, turn: TURN });
  assert.equal(t.status, 403);
  assert.match(t.text, /account_daily_cap/);
  assert.equal(anthropic.length, 0);
});

test('an unfinished paid run is given back; a finished one, a second end, and a run the server saw end with done are not', async () => {
  const env = billingEnv({ REFUND_SHARE: '0.2', REFUND_FLOOR_CREDITS: '500' });
  const dev = await device('runner');
  await send(env, dev, 'GET', '/v1/account');
  await deliver(env, completed('txn_run', 'runner', [{ price: 'pri_pack10' }]));
  const full = creditsToNano(1000, 3);
  const cost = costNano('claude-sonnet-5-5', USAGE.input_tokens, USAGE.output_tokens);

  const gaveUp = await send(env, dev, 'POST', '/v1/runs', { model: 'claude-sonnet-5-5' });
  nextType = 'stuck';
  await send(env, dev, 'POST', '/v1/turns', { runId: gaveUp.json.runId, fallback: false, turn: TURN });
  assert.equal((await ledger(env, 'runner')).paidNano, full - cost);
  const end = await send(env, dev, 'POST', '/v1/runs/end', { runId: gaveUp.json.runId, finished: false });
  assert.equal(end.status, 200, end.text);
  assert.equal(end.json.refundedCredits, nanoToCredits(cost, 3));
  assert.equal((await ledger(env, 'runner')).paidNano, full);
  await send(env, dev, 'POST', '/v1/runs/end', { runId: gaveUp.json.runId, finished: false });
  assert.equal((await ledger(env, 'runner')).paidNano, full, 'a second end gives nothing');

  // The app claims unfinished, but the server saw the run's last action was done.
  nextType = 'done';
  const done = await send(env, dev, 'POST', '/v1/runs', { model: 'claude-sonnet-5-5' });
  await send(env, dev, 'POST', '/v1/turns', { runId: done.json.runId, fallback: false, turn: TURN });
  const claim = await send(env, dev, 'POST', '/v1/runs/end', { runId: done.json.runId, finished: false });
  assert.equal(claim.json.refundedCredits, 0);

  const finished = await send(env, dev, 'POST', '/v1/runs', { model: 'claude-sonnet-5-5' });
  nextType = 'click';
  await send(env, dev, 'POST', '/v1/turns', { runId: finished.json.runId, fallback: false, turn: TURN });
  assert.equal((await send(env, dev, 'POST', '/v1/runs/end', { runId: finished.json.runId, finished: true })).json.refundedCredits, 0);
  assert.equal((await ledger(env, 'runner')).paidNano, full - 2 * cost);
});

test('give-backs stop at the monthly allowance', async () => {
  // A floor of one credit and no share: the first give-back is cut to one credit, the next gets nothing.
  const env = billingEnv({ REFUND_SHARE: '0', REFUND_FLOOR_CREDITS: '1' });
  const dev = await device('abuser');
  await send(env, dev, 'GET', '/v1/account');
  await deliver(env, completed('txn_ab', 'abuser', [{ price: 'pri_pack10' }]));
  nextType = 'stuck';
  const refunds: unknown[] = [];
  for (let i = 0; i < 2; i++) {
    const run = await send(env, dev, 'POST', '/v1/runs', { model: 'claude-sonnet-5-5' });
    await send(env, dev, 'POST', '/v1/turns', { runId: run.json.runId, fallback: false, turn: TURN });
    refunds.push((await send(env, dev, 'POST', '/v1/runs/end', { runId: run.json.runId, finished: false })).json.refundedCredits);
  }
  assert.deepEqual(refunds, [1, 0], 'a one-credit allowance gives back one credit, then nothing');
  const cost = costNano('claude-sonnet-5-5', USAGE.input_tokens, USAGE.output_tokens);
  assert.equal((await ledger(env, 'abuser')).paidNano, creditsToNano(1000, 3) - 2 * cost + creditsToNano(1, 3));
});

test('paid turns stop at the daily paid ceiling', async () => {
  const env = billingEnv({ PAID_DAILY_CAP_CREDITS: '1' });
  const dev = await device('capped');
  await send(env, dev, 'GET', '/v1/account');
  await deliver(env, completed('txn_cap', 'capped', [{ price: 'pri_pack10' }]));
  const run = await send(env, dev, 'POST', '/v1/runs', { model: 'claude-sonnet-5-5' });
  const t = await send(env, dev, 'POST', '/v1/turns', { runId: run.json.runId, fallback: false, turn: TURN });
  assert.equal(t.status, 403);
  assert.match(t.text, /paid_daily_cap/);
  assert.equal(anthropic.length, 0);
});

test("paid turns stop at the person's own daily limit, which they can raise or turn off", async () => {
  const env = billingEnv({ DAILY_LIMIT_CREDITS: '1' });
  const dev = await device('limited');
  await send(env, dev, 'GET', '/v1/account');
  await deliver(env, completed('txn_limit', 'limited', [{ price: 'pri_pack10' }]));
  const acct = await send(env, dev, 'GET', '/v1/account');
  assert.equal(acct.json.dailyLimitCredits, 1, 'the default shows until the person picks one');
  assert.equal(acct.json.spentTodayCredits, 0);
  const turn = async () => {
    const run = await send(env, dev, 'POST', '/v1/runs', { model: 'claude-sonnet-5-5' });
    return send(env, dev, 'POST', '/v1/turns', { runId: run.json.runId, fallback: false, turn: TURN });
  };
  const stopped = await turn();
  assert.equal(stopped.status, 403);
  assert.match(stopped.text, /daily_limit/);
  assert.doesNotMatch(stopped.text, /paid_daily_cap/);
  assert.equal(anthropic.length, 0);

  const raised = await send(env, dev, 'POST', '/v1/daily-limit', { credits: 500 });
  assert.equal(raised.status, 200);
  assert.equal(raised.json.dailyLimitCredits, 500);
  assert.equal((await turn()).status, 200);
  const after = await send(env, dev, 'GET', '/v1/account');
  assert.ok((after.json.spentTodayCredits as number) > 0, 'what credits paid today is shown');

  assert.equal((await send(env, dev, 'POST', '/v1/daily-limit', { credits: 0 })).json.dailyLimitCredits, 0, '0 turns the own limit off');
  for (const bad of [-1, 1.5, '300', 50_001, null]) assert.equal((await send(env, dev, 'POST', '/v1/daily-limit', { credits: bad })).status, 400);
});

test('HAIKU_ONLY runs everything on Haiku with no stronger retry, spends no credits and sells nothing', async () => {
  const env = billingEnv({ HAIKU_ONLY: 'on' });
  const dev = await device('haikuonly');
  await send(env, dev, 'GET', '/v1/account');
  await deliver(env, completed('txn_ho', 'haikuonly', [{ price: 'pri_pack10' }]));
  const before = (await ledger(env, 'haikuonly')).paidNano;
  const acct = await send(env, dev, 'GET', '/v1/account');
  assert.equal(acct.json.paid, false, 'credits pay for nothing, so the app offers no model choice');
  assert.equal(acct.json.haikuOnly, true);
  assert.equal(acct.json.sells, undefined, 'nothing on sale');

  nextType = 'stuck';
  const run = await send(env, dev, 'POST', '/v1/runs', { model: 'claude-opus-5-5' });
  assert.equal(run.json.model, 'claude-haiku-5-5', 'the choice is ignored');
  assert.equal(run.json.paid, false);
  assert.equal((await send(env, dev, 'POST', '/v1/turns', { runId: run.json.runId, fallback: false, turn: TURN })).status, 200);
  const retry = await send(env, dev, 'POST', '/v1/turns', { runId: run.json.runId, fallback: true, turn: TURN });
  assert.equal(retry.status, 403, 'no Sonnet retry');
  assert.deepEqual(anthropic.map((b) => b.model), ['claude-haiku-5-5']);
  assert.equal((await ledger(env, 'haikuonly')).paidNano, before, 'no credits spent');

  const rescue = await send(env, dev, 'POST', '/v1/runs', { rescue: true });
  assert.match(rescue.text, /haiku_only/);
  const checkout = await send(env, dev, 'POST', '/v1/checkout', { item: 'pack' });
  assert.equal(checkout.status, 403);
  assert.match(checkout.text, /not_selling/);
  assert.equal(paddle.length, 0);

  env.HAIKU_ONLY = 'off';
  assert.equal((await send(env, dev, 'GET', '/v1/account')).json.paid, true, '"off" lifts it');
  const lifted = await send(env, dev, 'POST', '/v1/runs', { model: 'claude-opus-5-5' });
  assert.equal(lifted.json.model, 'claude-opus-5-5');
});

test('turning HAIKU_ONLY on stops a stronger or paid run already open, and its stuck retry', async () => {
  const env = billingEnv({ HAIKU_ONLY: 'off' });
  const dev = await device('openbefore');
  await send(env, dev, 'GET', '/v1/account');
  await deliver(env, completed('txn_ob', 'openbefore', [{ price: 'pri_pack10' }]));
  const opus = await send(env, dev, 'POST', '/v1/runs', { model: 'claude-opus-5-5' });
  assert.equal(opus.json.model, 'claude-opus-5-5');
  env.HAIKU_ONLY = 'on';
  const t = await send(env, dev, 'POST', '/v1/turns', { runId: opus.json.runId, fallback: false, turn: TURN });
  assert.equal(t.status, 403);
  assert.match(t.text, /haiku_only/);
  assert.equal(anthropic.length, 0, 'Anthropic saw nothing');

  // A free run opened while off has a Sonnet retry stored with it.
  env.HAIKU_ONLY = 'off';
  const free = await device('openfree');
  nextType = 'stuck';
  const run = await send(env, free, 'POST', '/v1/runs', {});
  await send(env, free, 'POST', '/v1/turns', { runId: run.json.runId, fallback: false, turn: TURN });
  env.HAIKU_ONLY = 'on';
  assert.match((await send(env, free, 'POST', '/v1/turns', { runId: run.json.runId, fallback: true, turn: TURN })).text, /haiku_only/);
  assert.deepEqual(anthropic.map((b) => b.model), ['claude-haiku-5-5']);
});

test("HAIKU_ONLY ignores the alpha's stronger models, renews no Lite from credits and sells no Lite", async () => {
  const env = billingEnv({ HAIKU_ONLY: 'on', ALPHA_ENDS: '2999-01-01', LITE_MONTH_CREDITS: '400' });
  const dev = await device('alphaonly');
  await send(env, dev, 'GET', '/v1/account');
  await storage(env, 'alphaonly').put('state', { ...(await ledger(env, 'alphaonly')), alpha: true, strongUnlocked: true });
  const acct = await send(env, dev, 'GET', '/v1/account');
  assert.equal(acct.json.alpha, true);
  assert.equal(acct.json.strongModels, undefined, 'no model choice offered');
  const run = await send(env, dev, 'POST', '/v1/runs', { model: 'claude-opus-5-5' });
  assert.equal(run.json.model, 'claude-haiku-5-5');
  assert.equal(run.json.strongModels, undefined);

  const buyer = await device('liteonly');
  await send(env, buyer, 'GET', '/v1/account');
  await deliver(env, completed('txn_lo', 'liteonly', [{ price: 'pri_pack10' }]));
  assert.match((await send(env, buyer, 'POST', '/v1/lite', { buy: true })).text, /not_selling/);
  const paidBefore = (await ledger(env, 'liteonly')).paidNano;
  await storage(env, 'liteonly').put('state', { ...(await ledger(env, 'liteonly')), liteAutoRenew: true, haikuUntil: 0 });
  await send(env, buyer, 'GET', '/v1/account');
  await send(env, buyer, 'POST', '/v1/runs', {});
  assert.equal((await ledger(env, 'liteonly')).paidNano, paidBefore, 'Lite did not renew from credits');
});

test("turning HAIKU_ONLY on stops an alpha stronger-model run, and a FREE_MODEL run, already open", async () => {
  const env = billingEnv({ HAIKU_ONLY: 'off', ALPHA_ENDS: '2999-01-01' });
  const tester = await device('alphaopen');
  await send(env, tester, 'GET', '/v1/account');
  await storage(env, 'alphaopen').put('state', { ...(await ledger(env, 'alphaopen')), alpha: true, strongUnlocked: true });
  const alphaRun = await send(env, tester, 'POST', '/v1/runs', { model: 'claude-opus-5-5' });
  assert.equal(alphaRun.json.model, 'claude-opus-5-5');

  env.FREE_MODEL = 'claude-sonnet-5-5';
  const free = await device('freeopen');
  const freeRun = await send(env, free, 'POST', '/v1/runs', {});
  assert.equal(freeRun.json.model, 'claude-sonnet-5-5');

  env.HAIKU_ONLY = 'on';
  for (const [dev, run] of [[tester, alphaRun], [free, freeRun]] as const) {
    assert.match((await send(env, dev, 'POST', '/v1/turns', { runId: run.json.runId, fallback: false, turn: TURN })).text, /haiku_only/);
  }
  assert.equal(anthropic.length, 0, 'Anthropic saw nothing');
});

test('HAIKU_ONLY ignores FREE_MODEL and FREE_FALLBACK_MODEL', async () => {
  const env = billingEnv({ HAIKU_ONLY: 'on', FREE_MODEL: 'claude-sonnet-5-5', FREE_FALLBACK_MODEL: 'claude-opus-5-5' });
  const dev = await device('freemodels');
  nextType = 'stuck';
  const run = await send(env, dev, 'POST', '/v1/runs', {});
  assert.equal(run.json.model, 'claude-haiku-5-5');
  assert.equal((await send(env, dev, 'POST', '/v1/turns', { runId: run.json.runId, fallback: false, turn: TURN })).status, 200);
  assert.equal((await send(env, dev, 'POST', '/v1/turns', { runId: run.json.runId, fallback: true, turn: TURN })).status, 403);
  assert.deepEqual(anthropic.map((b) => b.model), ['claude-haiku-5-5']);
});

test('HAIKU_ONLY goes on and off through the admin settings, with no deploy, and takes only on or off', async () => {
  const ADMIN_TOKEN = 'admin-token-for-tests-0123456789';
  const env = billingEnv({ ADMIN_TOKEN });
  const settings = async (body: unknown) =>
    (await worker.fetch(new Request('https://allowance.test/v1/admin/settings', { method: 'POST', headers: { authorization: `Bearer ${ADMIN_TOKEN}` }, body: JSON.stringify(body) }), env)).status;
  const dev = await device('adminflip');
  await send(env, dev, 'GET', '/v1/account');
  await deliver(env, completed('txn_af', 'adminflip', [{ price: 'pri_pack10' }]));
  const open = await send(env, dev, 'POST', '/v1/runs', { model: 'claude-opus-5-5' });
  assert.equal(open.json.model, 'claude-opus-5-5');

  assert.equal(await settings({ HAIKU_ONLY: 'on' }), 200);
  assert.match((await send(env, dev, 'POST', '/v1/turns', { runId: open.json.runId, fallback: false, turn: TURN })).text, /haiku_only/);
  assert.equal((await send(env, dev, 'GET', '/v1/account')).json.haikuOnly, true);
  assert.equal(anthropic.length, 0);

  assert.equal(await settings({ HAIKU_ONLY: 'off' }), 200);
  const after = await send(env, dev, 'GET', '/v1/account');
  assert.deepEqual([after.json.haikuOnly, after.json.paid], [undefined, true]);
  const lifted = await send(env, dev, 'POST', '/v1/runs', { model: 'claude-opus-5-5' });
  assert.equal((await send(env, dev, 'POST', '/v1/turns', { runId: lifted.json.runId, fallback: false, turn: TURN })).status, 200);
  assert.deepEqual(anthropic.map((b) => b.model), ['claude-opus-5-5']);

  for (const bad of ['yes', 'ON', '']) assert.equal(await settings({ HAIKU_ONLY: bad }), 400);
});

test("the account's paid ceiling still holds with no own limit", async () => {
  const env = billingEnv({ PAID_DAILY_CAP_CREDITS: '1', DAILY_LIMIT_CREDITS: '0' });
  const dev = await device('ceiling');
  await send(env, dev, 'GET', '/v1/account');
  await deliver(env, completed('txn_ceiling', 'ceiling', [{ price: 'pri_pack10' }]));
  const run = await send(env, dev, 'POST', '/v1/runs', { model: 'claude-sonnet-5-5' });
  const t = await send(env, dev, 'POST', '/v1/turns', { runId: run.json.runId, fallback: false, turn: TURN });
  assert.match(t.text, /paid_daily_cap/);
});

test('a signed-in account is topped back up to the refill once a day, or once every REFILL_EVERY_DAYS; an account made with no welcome is not', async () => {
  const env = billingEnv({ DAILY_REFILL_ADVENTURES: '3' });
  const dev = await device('refilled');
  await storage(env, 'refilled').put('state', { adventures: 0, welcomed: true, runs: {}, day: '', spentTodayNano: 0, reservedNano: 0, refillDay: '2000-01-01' });
  assert.equal((await send(env, dev, 'GET', '/v1/account')).json.adventuresLeft, 3);
  await send(env, dev, 'POST', '/v1/runs', {});
  assert.equal((await send(env, dev, 'GET', '/v1/account')).json.adventuresLeft, 2, 'only once a day');
  // A top-up, not a pile: an account with more than the refill keeps what it has.
  await storage(env, 'refilled').put('state', { ...(await ledger(env, 'refilled')), adventures: 20, refillDay: '2000-01-01' });
  assert.equal((await send(env, dev, 'GET', '/v1/account')).json.adventuresLeft, 20);

  const weekly = billingEnv({ DAILY_REFILL_ADVENTURES: '3', REFILL_EVERY_DAYS: '7' });
  const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
  const wk = await device('weekly');
  await storage(weekly, 'weekly').put('state', { adventures: 0, welcomed: true, runs: {}, day: '', spentTodayNano: 0, reservedNano: 0, refillDay: ago(6) });
  assert.equal((await send(weekly, wk, 'GET', '/v1/account')).json.adventuresLeft, 0, 'not before the seventh day');
  assert.equal((await send(weekly, wk, 'POST', '/v1/runs', {})).status, 403, 'starting a run does not refill early either');
  await storage(weekly, 'weekly').put('state', { ...(await ledger(weekly, 'weekly')), refillDay: ago(7) });
  assert.equal((await send(weekly, wk, 'POST', '/v1/runs', {})).status, 200, 'a run started on the seventh day refills first');
  assert.equal((await send(weekly, wk, 'GET', '/v1/account')).json.adventuresLeft, 2);

  const third = await device('third');
  await storage(env, 'third').put('state', { adventures: 0, welcomed: true, runs: {}, day: '', spentTodayNano: 0, reservedNano: 0, noRefill: true });
  assert.equal((await send(env, third, 'GET', '/v1/account')).json.adventuresLeft, 0);
  const guest = await device('guestr');
  await storage(env, 'guestr').put('state', { adventures: 0, welcomed: true, runs: {}, day: '', spentTodayNano: 0, reservedNano: 0, guest: true });
  assert.equal((await send(env, guest, 'GET', '/v1/account')).json.adventuresLeft, 0, 'guests get no refill');
});

test('each bought pack adds unlimited Haiku time, stacking, that runs as the plan does and goes with a refund', async () => {
  const DAY = 86_400_000;
  const env = billingEnv({ PACK_HAIKU_DAYS: '90', DAILY_CAP_USD: '0.000001' });
  const dev = await device('haikufan');
  await send(env, dev, 'GET', '/v1/account');
  const t0 = Date.now();
  await deliver(env, completed('txn_h1', 'haikufan', [{ price: 'pri_pack25', quantity: 2 }]));
  const until1 = (await ledger(env, 'haikufan')).haikuUntil!;
  assert.ok(Math.abs(until1 - (t0 + 180 * DAY)) < 60_000, 'two packs, 180 days');
  await deliver(env, completed('txn_h1', 'haikufan', [{ price: 'pri_pack25', quantity: 2 }]));
  assert.equal((await ledger(env, 'haikufan')).haikuUntil, until1, 'a redelivered webhook adds no time');
  await deliver(env, completed('txn_h2', 'haikufan', [{ price: 'pri_pack25' }]));
  assert.equal((await ledger(env, 'haikufan')).haikuUntil, until1 + 90 * DAY, 'a later pack stacks on the time held');
  assert.equal((await send(env, dev, 'GET', '/v1/account')).json.haikuUntil, new Date(until1 + 90 * DAY).toISOString());

  // No choice runs on Haiku as the plan does: no adventure, no credits, and the empty free pool does not stop it.
  const before = await ledger(env, 'haikufan');
  const run = await send(env, dev, 'POST', '/v1/runs', {});
  assert.deepEqual([run.json.onPlan, run.json.paid, run.json.model], [true, false, 'claude-haiku-5-5']);
  assert.equal((await send(env, dev, 'POST', '/v1/turns', { runId: run.json.runId, fallback: false, turn: TURN })).status, 200);
  const after = await ledger(env, 'haikufan');
  assert.deepEqual([after.adventures, after.paidNano], [before.adventures, before.paidNano]);
  assert.equal((await send(env, dev, 'POST', '/v1/runs', { model: 'claude-sonnet-5-5' })).json.paid, true, 'Sonnet still spends credits');

  const refund = (id: string, txn: string) => ({ event_type: 'adjustment.updated', data: { id, action: 'refund', status: 'approved', transaction_id: txn, totals: { subtotal: '1000' } } });
  paddleReply = () => ({ data: { id: 'txn_h1', custom_data: { allowance_account: 'haikufan' }, details: { totals: { subtotal: '1000' } } } });
  await deliver(env, refund('adj_h1', 'txn_h1'));
  assert.equal((await ledger(env, 'haikufan')).haikuUntil, until1 - 90 * DAY, 'a full refund takes its 180 days back');
});

test('with PACK_HAIKU_DAYS unset, a pack adds credits only', async () => {
  const env = billingEnv();
  const dev = await device('plainpack');
  await send(env, dev, 'GET', '/v1/account');
  await deliver(env, completed('txn_p0', 'plainpack', [{ price: 'pri_pack25' }]));
  assert.equal((await ledger(env, 'plainpack')).haikuUntil, undefined);
  assert.equal((await send(env, dev, 'POST', '/v1/runs', {})).json.paid, true);
});

test('Lite by card: a no-credit plan entry is sold and named in the account answer, and its payment runs Haiku with ads off for the period', async () => {
  const env = billingEnv({ PADDLE_CATALOG: JSON.stringify({ pack: { price: 'pri_pack25', credits: 2500, maxQuantity: 4 }, 'lite-year': { price: 'pri_lite_y', credits: 0, plan: true }, freebie: { price: 'pri_free', credits: 0 } }) });
  const dev = await device('liteholder');
  const before = await send(env, dev, 'GET', '/v1/account');
  assert.deepEqual(before.json.sells, ['pack', 'lite-year'], 'a pack with no credits is not for sale');
  paddleReply = () => ({ data: { id: 'txn_ly', checkout: { url: 'https://allowance.test/checkout?_ptxn=txn_ly' } } });
  assert.equal((await send(env, dev, 'POST', '/v1/checkout', { item: 'lite-year' })).status, 200);
  assert.deepEqual((paddle.at(-1)!.body as { items: unknown }).items, [{ price_id: 'pri_lite_y', quantity: 1 }]);
  assert.equal((await send(env, dev, 'POST', '/v1/checkout', { item: 'freebie' })).status, 400);

  const periodEnd = new Date(Date.now() + 365 * 86_400_000).toISOString();
  await deliver(env, completed('txn_ly', 'liteholder', [{ price: 'pri_lite_y' }], { subscription_id: 'sub_ly', billing_period: { ends_at: periodEnd } }));
  const after = await send(env, dev, 'GET', '/v1/account');
  assert.deepEqual([after.json.credits, after.json.adsOffUntil, (after.json.plan as { renews?: string } | undefined)?.renews], [0, periodEnd, periodEnd]);
  const run = await send(env, dev, 'POST', '/v1/runs', {});
  assert.deepEqual([run.json.onPlan, run.json.model], [true, 'claude-haiku-5-5']);
  assert.equal((await send(env, dev, 'POST', '/v1/checkout', { item: 'lite-year' })).json.error, 'already_on_plan');
});

test('a run id the server never made, a prototype name among them, ends nothing and leaves later refunds alone', async () => {
  const env = billingEnv({ REFUND_SHARE: '0.2', REFUND_FLOOR_CREDITS: '500' });
  const dev = await device('hostile');
  await send(env, dev, 'GET', '/v1/account');
  await deliver(env, completed('txn_hostile', 'hostile', [{ price: 'pri_pack10' }]));
  try {
    const proto = await send(env, dev, 'POST', '/v1/runs/end', { runId: '__proto__', finished: false });
    assert.equal(proto.status, 400, proto.text);
    // Names the id pattern accepts but that only the object's prototype holds.
    for (const runId of ['constructor', 'hasOwnProperty', 'valueOf-0000']) {
      const r = await send(env, dev, 'POST', '/v1/runs/end', { runId, finished: false });
      assert.deepEqual([r.status, r.json.error], [404, 'unknown_run'], runId);
    }
    assert.equal(Object.hasOwn(Object.prototype, 'ended'), false, 'nothing was written onto Object.prototype');
    assert.equal(Object.hasOwn(Object, 'ended'), false, 'nothing was written onto Object');

    const cost = costNano('claude-sonnet-5-5', USAGE.input_tokens, USAGE.output_tokens);
    const run = await send(env, dev, 'POST', '/v1/runs', { model: 'claude-sonnet-5-5' });
    nextType = 'stuck';
    await send(env, dev, 'POST', '/v1/turns', { runId: run.json.runId, fallback: false, turn: TURN });
    const end = await send(env, dev, 'POST', '/v1/runs/end', { runId: run.json.runId, finished: false });
    assert.equal(end.json.refundedCredits, nanoToCredits(cost, 3), 'a real unfinished paid run is still given back');
  } finally {
    delete (Object.prototype as { ended?: unknown }).ended;
    delete (Object as { ended?: unknown }).ended;
  }
});

test('a checkout item named after a prototype property is unknown, and Paddle is not asked', async () => {
  const env = billingEnv();
  const dev = await device('protoshopper');
  await send(env, dev, 'GET', '/v1/account');
  for (const item of ['__proto__', 'constructor', 'toString']) {
    const r = await send(env, dev, 'POST', '/v1/checkout', { item });
    assert.deepEqual([r.status, r.json.error], [400, 'unknown_item'], item);
  }
  assert.equal(paddle.length, 0);
});

test('a signed nonce spelled like a prototype property is spent once, not refused as a replay', async () => {
  const env = billingEnv();
  const dev = await device('protononce');
  for (const nonce of ['__defineGetter__', '__lookupSetter__', 'propertyIsEnumerable']) {
    const first = await send(env, dev, 'GET', '/v1/account', undefined, nonce);
    assert.equal(first.status, 200, `${nonce}: ${first.text}`);
    const again = await send(env, dev, 'GET', '/v1/account', undefined, nonce);
    assert.equal(again.status, 401, `${nonce} replayed`);
  }
});

test('a device nonce spelled like a prototype property is spent once, not refused as a replay', async () => {
  const env = billingEnv();
  const registry = env.DEVICES.get(env.DEVICES.idFromName('device-proto'));
  const spend = async (nonce: string) => {
    const now = Date.now();
    const res = await registry.fetch(new Request('https://do/', { method: 'POST', body: JSON.stringify({ op: 'spendNonce', nonce, forgetAt: now + 60_000, now }) }));
    return ((await res.json()) as { ok: boolean }).ok;
  };
  for (const nonce of ['__defineGetter__', 'propertyIsEnumerable']) {
    assert.equal(await spend(nonce), true, nonce);
    assert.equal(await spend(nonce), false, `${nonce} replayed`);
  }
});
