/**
 * The monthly plan's levels: the server lists them, starts one through the checkout, and moves a running plan up (charged
 * now, credited by its webhook up to the step between levels) or down (at the next renewal); the app reads the levels,
 * passes a level through the buy IPC, opens no browser for a change, and words the level in Settings.
 */

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import worker from '../server/allowance/src/worker.js';
import { b64url, hmacHex, mintSession, sha256Hex, signingString } from '../server/allowance/src/auth.js';
import type { Env } from '../server/allowance/src/env.js';
import { creditsToNano } from '../server/allowance/src/billing.js';
import { makeEnv, SECRET } from './allowance-fakes.js';
import { checkoutUrl, creditsOf } from '../main/electron/allowance-credits.js';
import { buyItem } from '../main/electron/allowance-lite.js';
import { creditsMessage } from '../renderer/CreditsSection.js';
import { levelLabel, planChoices } from '../renderer/PlanLevels.js';

const WEBHOOK_SECRET = 'pdl_ntfset_test_secret';
const CATALOG = JSON.stringify({
  pack: { price: 'pri_pack', credits: 2500, maxQuantity: 4 },
  'plan-50': { price: 'pri_50', credits: 5000, plan: true },
  'plan-10': { price: 'pri_10', credits: 1000, plan: true },
  'plan-200': { price: '', credits: 20000, plan: true },
  'lite-year': { price: 'pri_lite', credits: 0, plan: true },
});
const env = (extra: Record<string, unknown> = {}) =>
  makeEnv({
    PADDLE_CATALOG: JSON.stringify({ ...JSON.parse(CATALOG), ...extra }),
    PADDLE_WEBHOOK_SECRET: WEBHOOK_SECRET,
    PADDLE_API_KEY: 'k',
    PADDLE_API_BASE: 'https://paddle.test',
    CHECKOUT_URL: 'https://allowance.test/checkout',
    CREDIT_MARKUP: '3',
  });

interface Device {
  token: string;
  priv: CryptoKey;
}

async function device(account: string): Promise<Device> {
  const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  const pub = b64url(await crypto.subtle.exportKey('raw', pair.publicKey));
  return { token: await mintSession(SECRET, account, pub, 3600), priv: pair.privateKey };
}

async function send(e: Env, dev: Device, method: string, path: string, body?: unknown) {
  const bytes = new TextEncoder().encode(body === undefined ? '' : JSON.stringify(body));
  const time = String(Date.now());
  const nonce = crypto.randomUUID();
  const sig = await crypto.subtle.sign({ name: 'Ed25519' }, dev.priv, new TextEncoder().encode(signingString(method, path, time, nonce, await sha256Hex(bytes))));
  const res = await worker.fetch(
    new Request(`https://allowance.test${path}`, {
      method,
      headers: { authorization: `Bearer ${dev.token}`, 'x-sb-time': time, 'x-sb-nonce': nonce, 'x-sb-signature': b64url(sig) },
      ...(method === 'GET' ? {} : { body: bytes }),
    }),
    e,
  );
  const text = await res.text();
  return { status: res.status, text, json: JSON.parse(text) as Record<string, unknown> };
}

async function deliver(e: Env, event: unknown) {
  const raw = JSON.stringify(event);
  const ts = String(Math.floor(Date.now() / 1000));
  const h1 = await hmacHex(WEBHOOK_SECRET, `${ts}:${raw}`);
  const res = await worker.fetch(new Request('https://allowance.test/v1/paddle', { method: 'POST', headers: { 'paddle-signature': `ts=${ts};h1=${h1}` }, body: raw }), e);
  assert.equal(res.status, 200, await res.text());
}

const txn = (id: string, account: string | null, price: string, subtotal: number, extra: Record<string, unknown> = {}) => ({
  event_type: 'transaction.completed',
  data: {
    id,
    status: 'completed',
    custom_data: account ? { product: 'browser', allowance_account: account } : null,
    items: [{ price: { id: price }, quantity: 1 }],
    details: { totals: { subtotal: String(subtotal) } },
    subscription_id: 'sub_1',
    currency_code: 'USD',
    ...extra,
  },
});

type State = { paidNano?: number; plan?: { level?: number; periodEnd: number } };
const state = async (e: Env, account: string) =>
  (await (e.ACCOUNTS as unknown as { storage(n: string): { get<T>(k: string): Promise<T | undefined> } }).storage(account).get<State>('state'))!;

let calls: { method: string; url: string; body: unknown }[] = [];
let patchStatus = 200;
const realFetch = globalThis.fetch;
const realLog = console.log;
beforeEach(() => {
  calls = [];
  patchStatus = 200;
  console.log = () => {};
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (method === 'PATCH') return new Response(JSON.stringify(patchStatus === 200 ? { data: { id: 'sub_1' } } : { error: { code: 'subscription_payment_declined' } }), { status: patchStatus });
    if (url.includes('/subscriptions/')) return new Response(JSON.stringify({ data: { id: 'sub_1', custom_data: { allowance_account: 'climber' } } }), { status: 200 });
    return new Response(JSON.stringify({ data: { id: 'txn_new', checkout: { url: 'https://allowance.test/checkout?_ptxn=txn_new' } } }), { status: 200 });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  console.log = realLog;
});

const periodEnd = () => new Date(Date.now() + 30 * 86_400_000).toISOString();

/** An account on the $10 level, its first month paid. */
async function onTenDollars(e: Env) {
  const dev = await device('climber');
  await send(e, dev, 'GET', '/v1/account');
  await deliver(e, txn('txn_first', 'climber', 'pri_10', 1000, { origin: 'web', billing_period: { ends_at: periodEnd() } }));
  return dev;
}

test('the account answer lists the priced plan levels cheapest first, without Lite, and the running level', async () => {
  const e = env();
  const dev = await device('climber');
  const before = await send(e, dev, 'GET', '/v1/account');
  assert.deepEqual(before.json.planLevels, [
    { item: 'plan-10', credits: 1000 },
    { item: 'plan-50', credits: 5000 },
  ]);
  await deliver(e, txn('txn_first', 'climber', 'pri_10', 1000, { origin: 'web', billing_period: { ends_at: periodEnd() } }));
  const after = await send(e, dev, 'GET', '/v1/account');
  assert.equal((after.json.plan as { level?: number }).level, 1000);
  assert.equal(after.json.credits, 1000);
});

test('starting a level with no plan running opens the checkout for it', async () => {
  const e = env();
  const dev = await device('climber');
  await send(e, dev, 'GET', '/v1/account');
  const r = await send(e, dev, 'POST', '/v1/checkout', { item: 'plan-50' });
  assert.equal(r.json.url, 'https://allowance.test/checkout?_ptxn=txn_new', r.text);
  assert.deepEqual(calls.map((c) => c.method), ['POST']);
});

test('moving up changes the subscription with a charge now, and its webhook credits what it paid, never past the step', async () => {
  const e = env();
  const dev = await onTenDollars(e);
  calls = [];
  const r = await send(e, dev, 'POST', '/v1/checkout', { item: 'plan-50' });
  assert.deepEqual([r.status, r.json.changed], [200, 'up'], r.text);
  assert.deepEqual(calls, [
    {
      method: 'PATCH',
      url: 'https://paddle.test/subscriptions/sub_1',
      body: { items: [{ price_id: 'pri_50', quantity: 1 }], proration_billing_mode: 'prorated_immediately', on_payment_failure: 'prevent_change' },
    },
  ]);
  const base = (await state(e, 'climber')).paidNano!;
  // Half the month left: the $40 step is charged at $20, and $20 of credits come in.
  await deliver(e, txn('txn_up', null, 'pri_50', 2000, { origin: 'subscription_update' }));
  const s = await state(e, 'climber');
  assert.deepEqual([s.paidNano! - base, s.plan!.level], [creditsToNano(2000, 3), 5000]);
  await deliver(e, txn('txn_up', null, 'pri_50', 2000, { origin: 'subscription_update' }));
  assert.equal((await state(e, 'climber')).paidNano, s.paidNano, 'a redelivery credits nothing');

  // A charge reading more than the step (from $50 back to $10 and up again) is held to the step.
  const e2 = env();
  await onTenDollars(e2);
  const base2 = (await state(e2, 'climber')).paidNano!;
  await deliver(e2, txn('txn_big', null, 'pri_50', 9999, { origin: 'subscription_update' }));
  assert.equal((await state(e2, 'climber')).paidNano! - base2, creditsToNano(4000, 3));
});

test('moving down charges nothing now and takes effect at the renewal, which pays the lower level', async () => {
  const e = env();
  const dev = await device('climber');
  await send(e, dev, 'GET', '/v1/account');
  await deliver(e, txn('txn_first', 'climber', 'pri_50', 5000, { origin: 'web', billing_period: { ends_at: periodEnd() } }));
  const base = (await state(e, 'climber')).paidNano!;
  calls = [];
  const r = await send(e, dev, 'POST', '/v1/checkout', { item: 'plan-10' });
  assert.deepEqual([r.status, r.json.changed], [200, 'down'], r.text);
  assert.equal((calls[0]!.body as { proration_billing_mode: string }).proration_billing_mode, 'do_not_bill');
  const s = await state(e, 'climber');
  assert.deepEqual([s.paidNano, s.plan!.level], [base, 1000]);
  const next = new Date(Date.now() + 60 * 86_400_000).toISOString();
  await deliver(e, txn('txn_renew', null, 'pri_10', 1000, { origin: 'subscription_recurring', billing_period: { ends_at: next } }));
  assert.equal((await state(e, 'climber')).paidNano! - base, creditsToNano(1000, 3));
});

test('the same level, a declined card and Lite by card change nothing', async () => {
  const e = env();
  const dev = await onTenDollars(e);
  calls = [];
  const same = await send(e, dev, 'POST', '/v1/checkout', { item: 'plan-10' });
  assert.deepEqual([same.status, same.json.error, calls.length], [409, 'same_level', 0]);
  patchStatus = 400;
  const declined = await send(e, dev, 'POST', '/v1/checkout', { item: 'plan-50' });
  assert.deepEqual([declined.status, declined.json.error], [502, 'change_failed']);
  assert.equal((await state(e, 'climber')).plan!.level, 1000);

  const e2 = env();
  const dev2 = await device('climber');
  await send(e2, dev2, 'GET', '/v1/account');
  await deliver(e2, txn('txn_lite', 'climber', 'pri_lite', 4000, { origin: 'web', billing_period: { ends_at: periodEnd() } }));
  calls = [];
  const lite = await send(e2, dev2, 'POST', '/v1/checkout', { item: 'plan-10' });
  assert.deepEqual([lite.status, lite.json.error, calls.length], [409, 'already_on_plan', 0]);
});

test('the app reads the levels, opens no browser for a change, and words the level', async () => {
  const s = creditsOf({
    plan: { renews: '2026-12-09T00:00:00.000Z', level: 2500 },
    planLevels: [{ item: 'plan-10', credits: 1000 }, { item: 'plan-25', credits: 2500 }, { item: 'gold', credits: 5 }, { item: 'plan-9', credits: 0 }],
  });
  assert.deepEqual([s.planLevel, s.planLevels], [2500, [{ item: 'plan-10', credits: 1000 }, { item: 'plan-25', credits: 2500 }]]);
  assert.equal(levelLabel(2500), '$25 a month (2,500 credits)');
  const base = { configured: true, signedIn: true, adventuresLeft: 3, providers: [] as Array<'apple' | 'google' | 'email'> };
  assert.match(creditsMessage({ ...base, credits: 0, planRenews: '2026-12-09T12:00:00.000Z', planLevel: 2500 }), /Your \$25 monthly plan renews Dec 9\./);
  const levels = s.planLevels!;
  assert.equal(planChoices({ ...base, planLevels: levels }).length, 2, 'no plan: every level');
  assert.equal(planChoices({ ...base, planLevels: levels, planRenews: '2026-12-09T00:00:00.000Z', planLevel: 1000 }).length, 2, 'on a level: every level');
  assert.deepEqual(planChoices({ ...base, planLevels: levels, planRenews: '2026-12-09T00:00:00.000Z' }), [], 'Lite by card: none');
  assert.deepEqual(planChoices({ ...base, signedIn: false, planLevels: levels }), []);

  const e = env();
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const token = await mintSession(SECRET, 'climber', publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('base64url'), 3600);
  const opts = { baseUrl: 'https://allowance.test', sessionToken: token, deviceKey: privateKey, fetchImpl: ((u: RequestInfo | URL, init?: RequestInit) => worker.fetch(new Request(String(u), init), e)) as typeof fetch };
  await deliver(e, txn('txn_first', 'climber', 'pri_10', 1000, { origin: 'web', billing_period: { ends_at: periodEnd() } }));
  const opened: string[] = [];
  await buyItem(opts, 'plan-50', 1, async (url) => void opened.push(url));
  assert.deepEqual(opened, [], 'a change has nothing to pay in the browser');
  assert.equal(await checkoutUrl(opts, 'plan-10', 1).catch((err: Error) => err.message), 'You are already on that level.');
});

test('an upgrade paid in another currency credits its US dollar payout, and a refund of it keeps the plan running', async () => {
  const e = env();
  await onTenDollars(e);
  const base = (await state(e, 'climber')).paidNano!;
  // 1,900 euro cents paid; Paddle's payout to the seller is 2,050 US cents, which is what the credits follow.
  await deliver(e, txn('txn_eur', null, 'pri_50', 1900, { origin: 'subscription_update', currency_code: 'EUR', details: { totals: { subtotal: '1900' }, payout_totals: { subtotal: '2050', currency_code: 'USD' } } }));
  assert.equal((await state(e, 'climber')).paidNano! - base, creditsToNano(2050, 3));
  const answers = (url: string) =>
    url.includes('/subscriptions/') ? { id: 'sub_1', custom_data: { allowance_account: 'climber' } } : { id: 'txn_eur', subscription_id: 'sub_1', custom_data: null, details: { totals: { subtotal: '1900' } } };
  globalThis.fetch = (async (input: RequestInfo | URL) => new Response(JSON.stringify({ data: answers(String(input)) }), { status: 200 })) as typeof fetch;
  await deliver(e, { event_type: 'adjustment.created', data: { id: 'adj_1', action: 'refund', status: 'approved', transaction_id: 'txn_eur', totals: { subtotal: '1900' } } });
  const s = await state(e, 'climber');
  assert.equal(s.paidNano, base, 'the refund takes the upgrade credits back');
  assert.equal((s.plan as { canceled?: boolean }).canceled, undefined, 'the month already paid keeps running');
});

test('two upgrade charges arriving out of order leave the higher level', async () => {
  const e = env({ 'plan-25': { price: 'pri_25', credits: 2500, plan: true } });
  await onTenDollars(e);
  await deliver(e, txn('txn_to50', null, 'pri_50', 1000, { origin: 'subscription_update' }));
  await deliver(e, txn('txn_to25', null, 'pri_25', 500, { origin: 'subscription_update' }));
  assert.equal((await state(e, 'climber')).plan!.level, 5000);
});
