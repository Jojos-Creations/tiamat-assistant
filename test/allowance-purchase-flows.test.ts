/**
 * Buying through the allowance server's Paddle routes: who may check out while HAIKU_ONLY is on (TEST_BUYERS, sandbox
 * only), and what plan renewals, subscription statuses and refunds do to a ledger. Pack and plan-ladder basics are in
 * allowance-billing and allowance-plan-ladder.test.ts.
 */

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../server/allowance/src/worker.js';
import { b64url, hmacHex, mintSession, sha256Hex, signingString } from '../server/allowance/src/auth.js';
import type { Env } from '../server/allowance/src/env.js';
import { paddleSandbox } from '../server/allowance/src/paddle.js';
import { parseSettingChanges, TEST_BUYERS_MAX } from '../server/allowance/src/settings.js';
import { makeEnv, SECRET } from './allowance-fakes.js';
import { creditsToNano } from '../server/allowance/src/billing.js';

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

async function send(env: Env, dev: Device, method: string, path: string, body?: unknown) {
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
    env,
  );
  const text = await res.text();
  return { status: res.status, text, json: JSON.parse(text) as Record<string, unknown> };
}

const WEBHOOK_SECRET = 'pdl_ntfset_test_secret';

async function deliver(env: Env, event: unknown) {
  const raw = JSON.stringify(event);
  const ts = String(Math.floor(Date.now() / 1000));
  const h1 = await hmacHex(WEBHOOK_SECRET, `${ts}:${raw}`);
  const res = await worker.fetch(new Request('https://allowance.test/v1/paddle', { method: 'POST', headers: { 'paddle-signature': `ts=${ts};h1=${h1}` }, body: raw }), env);
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

type State = {
  adventures: number;
  paidNano?: number;
  haikuUntil?: number;
  plan?: { periodEnd: number; canceled?: boolean; subId: string; level?: number };
  txns?: Record<string, { nano: number; total: number; planSubId?: string; takenBackNano?: number; adjustments?: string[]; refundedShare?: number }>;
};
type Store = { get<T>(k: string): Promise<T | undefined>; put(k: string, v: unknown): Promise<void> };
const storage = (env: Env, account: string) => (env.ACCOUNTS as unknown as { storage(n: string): Store }).storage(account);
const ledger = async (env: Env, account: string) => (await storage(env, account).get<State>('state'))!;
const patch = async (env: Env, account: string, over: Record<string, unknown>) => storage(env, account).put('state', { ...(await ledger(env, account)), ...over });

const CATALOG = JSON.stringify({
  pack10: { price: 'pri_pack10', credits: 1000 },
  pack: { price: 'pri_pack25', credits: 2500, maxQuantity: 4 },
  plan: { price: 'pri_plan', credits: 1500, plan: true },
});
const DAY = 86_400_000;

const payEnv = (over: Partial<Env> = {}) =>
  makeEnv({
    PADDLE_CATALOG: CATALOG,
    PADDLE_WEBHOOK_SECRET: WEBHOOK_SECRET,
    PADDLE_API_KEY: 'pdl_sdbx_apikey_test',
    PADDLE_API_BASE: 'https://paddle.test',
    CHECKOUT_URL: 'https://allowance.test/checkout',
    CREDIT_MARKUP: '3',
    ...over,
  });

/** Wired to Paddle's sandbox, the one place TEST_BUYERS counts. */
const sandboxEnv = (over: Partial<Env> = {}) =>
  payEnv({ PADDLE_API_BASE: 'https://sandbox-api.paddle.com', PADDLE_CLIENT_TOKEN: 'test_clienttoken0123456789', HAIKU_ONLY: 'on', TEST_BUYERS: 'tester', ...over });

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
const iso = (ms: number) => new Date(ms).toISOString();
const subscription = (type: string, id: string, account: string, status: string, extra: Record<string, unknown> = {}) => ({
  event_type: type,
  data: { id, status, custom_data: { allowance_account: account }, ...extra },
});
const refund = (id: string, txn: string, subtotal: string) => ({ event_type: 'adjustment.updated', data: { id, action: 'refund', status: 'approved', transaction_id: txn, totals: { subtotal } } });

const TURN = {
  goal: 'Find the opening hours',
  digest: { url: 'https://example.com/', title: 'Example', excerpt: 'A page.', elements: [{ ref: 'r1', role: 'link', name: 'Hours', visible: true, enabled: true }] },
  history: [],
};

let paddle: { url: string; method?: string; body: unknown }[] = [];
let paddleReply: (url: string) => unknown = () => ({ data: {} });
let models: unknown[] = [];
const realFetch = globalThis.fetch;
const realLog = console.log;

beforeEach(() => {
  paddle = [];
  models = [];
  paddleReply = () => ({ data: { id: 'txn_new', checkout: { url: 'https://allowance.test/checkout?_ptxn=txn_new' } } });
  console.log = () => {};
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (/^https:\/\/(paddle\.test|sandbox-api\.paddle\.com|api\.paddle\.com)/.test(url)) {
      paddle.push({ url, method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      return new Response(JSON.stringify(paddleReply(url)), { status: 200 });
    }
    models.push((JSON.parse(String(init?.body)) as { model: unknown }).model);
    const body = { type: 'message', stop_reason: 'tool_use', content: [{ type: 'tool_use', input: { type: 'click', ref: 'r1' } }], usage: { input_tokens: 4_000, output_tokens: 300 } };
    return new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  console.log = realLog;
});

test('only a Paddle sandbox counts: a test_ client token and the sandbox API host together, never one alone', () => {
  const env = (token: string | undefined, base: string | undefined) => ({ PADDLE_CLIENT_TOKEN: token, PADDLE_API_BASE: base }) as Env;
  assert.equal(paddleSandbox(env('test_abc', 'https://sandbox-api.paddle.com')), true);
  assert.equal(paddleSandbox(env('test_abc', undefined)), true, 'the API base defaults to the sandbox');
  assert.equal(paddleSandbox(env('live_abc', 'https://sandbox-api.paddle.com')), false);
  assert.equal(paddleSandbox(env('test_abc', 'https://api.paddle.com')), false);
  assert.equal(paddleSandbox(env('test_abc', 'https://sandbox-api.paddle.com.evil.test')), false);
  assert.equal(paddleSandbox(env('test_abc', 'not a url')), false);
  assert.equal(paddleSandbox(env(undefined, 'https://sandbox-api.paddle.com')), false);
});

test('HAIKU_ONLY with TEST_BUYERS in the sandbox: a listed account checks out, buys Lite and sees what is sold; everyone else stays shut out', async () => {
  const env = sandboxEnv({ LITE_MONTH_CREDITS: '400' });
  const tester = await device('tester');
  const stranger = await device('stranger');
  for (const d of [tester, stranger]) await send(env, d, 'GET', '/v1/account');
  for (const who of ['tester', 'stranger']) await deliver(env, completed(`txn_${who}`, who, [{ price: 'pri_pack25' }]));

  const t = await send(env, tester, 'GET', '/v1/account');
  assert.deepEqual(t.json.sells, ['pack10', 'pack', 'plan'], 'the listed account is shown what is on sale');
  assert.deepEqual([t.json.haikuOnly, t.json.paid], [true, false], 'but runs stay Haiku-only');
  const s = await send(env, stranger, 'GET', '/v1/account');
  assert.deepEqual([s.json.sells, s.json.haikuOnly], [undefined, true]);

  assert.equal((await send(env, tester, 'POST', '/v1/checkout', { item: 'pack', quantity: 2 })).status, 200);
  assert.equal((await send(env, tester, 'POST', '/v1/checkout', { item: 'plan' })).status, 200, 'the plan ladder opens too');
  assert.equal(paddle.length, 2);
  const refused = await send(env, stranger, 'POST', '/v1/checkout', { item: 'pack' });
  assert.deepEqual([refused.status, refused.json.error, paddle.length], [403, 'not_selling', 2]);

  assert.equal((await send(env, tester, 'POST', '/v1/lite', { buy: true })).status, 200, 'Lite from credits is open to the listed account');
  assert.ok((await ledger(env, 'tester')).haikuUntil! > Date.now());
  assert.deepEqual([(await send(env, stranger, 'POST', '/v1/lite', { buy: true })).json.error, (await ledger(env, 'stranger')).haikuUntil], ['not_selling', undefined]);

  // Selling is all that opened: the listed account's run is Haiku, its choice ignored, and no stronger retry.
  const run = await send(env, tester, 'POST', '/v1/runs', { model: 'claude-opus-5-5' });
  assert.deepEqual([run.json.model, run.json.paid], ['claude-haiku-5-5', false]);
  assert.equal((await send(env, tester, 'POST', '/v1/turns', { runId: run.json.runId, fallback: false, turn: TURN })).status, 200);
  assert.equal((await send(env, tester, 'POST', '/v1/turns', { runId: run.json.runId, fallback: true, turn: TURN })).status, 403);
  assert.deepEqual(models, ['claude-haiku-5-5']);
});

test('HAIKU_ONLY in the sandbox: Lite renews from credits for a listed buyer, at a run and at a balance check, and never for anyone else', async () => {
  const env = sandboxEnv({ LITE_MONTH_CREDITS: '400' });
  const lapsed = () => Date.now() - 1000;
  const who = ['tester', 'stranger'];
  for (const a of who) {
    const d = await device(a);
    await send(env, d, 'GET', '/v1/account');
    await deliver(env, completed(`txn_${a}`, a, [{ price: 'pri_pack25' }]));
    assert.equal((await send(env, d, 'POST', '/v1/lite', { autoRenew: true })).status, 200, `${a}: renewal can be turned on`);
  }
  const credits = async (a: string) => (await ledger(env, a)).paidNano;
  const before = Object.fromEntries(await Promise.all(who.map(async (a) => [a, await credits(a)])));

  for (const [route, call] of [
    ['a run', (d: Awaited<ReturnType<typeof device>>) => send(env, d, 'POST', '/v1/runs', {})],
    ['a balance check', (d: Awaited<ReturnType<typeof device>>) => send(env, d, 'GET', '/v1/account')],
  ] as const) {
    for (const a of who) await patch(env, a, { haikuUntil: lapsed(), paidNano: before[a] });
    for (const a of who) await call(await device(a));
    const t = await ledger(env, 'tester');
    assert.equal(t.paidNano, before.tester! - creditsToNano(400, 3), `${route}: the listed buyer's lapsed Lite is renewed from credits`);
    assert.ok(t.haikuUntil! > Date.now() + 25 * DAY, `${route}: for a month`);
    const s = await ledger(env, 'stranger');
    assert.deepEqual([s.paidNano, s.haikuUntil! < Date.now()], [before.stranger, true], `${route}: an unlisted account's Lite stays lapsed and its credits untouched`);
  }
});

test('TEST_BUYERS does nothing against live Paddle keys, or a sandbox half-configured', async () => {
  const wiring: Partial<Env>[] = [
    { PADDLE_CLIENT_TOKEN: 'live_clienttoken0123456789', PADDLE_API_BASE: 'https://api.paddle.com' },
    { PADDLE_CLIENT_TOKEN: 'live_clienttoken0123456789' },
    { PADDLE_API_BASE: 'https://api.paddle.com' },
    { PADDLE_CLIENT_TOKEN: undefined },
  ];
  for (const over of wiring) {
    const env = sandboxEnv({ LITE_MONTH_CREDITS: '400', ...over });
    const dev = await device('tester');
    await send(env, dev, 'GET', '/v1/account');
    await deliver(env, completed('txn_t', 'tester', [{ price: 'pri_pack25' }]));
    const label = JSON.stringify(over);
    assert.equal((await send(env, dev, 'GET', '/v1/account')).json.sells, undefined, label);
    assert.equal((await send(env, dev, 'POST', '/v1/checkout', { item: 'pack' })).status, 403, label);
    assert.equal((await send(env, dev, 'POST', '/v1/lite', { buy: true })).json.error, 'not_selling', label);
  }
  assert.equal(paddle.length, 0, 'no transaction was made');
});

test('with HAIKU_ONLY off, selling is open to everyone and TEST_BUYERS changes nothing', async () => {
  const env = sandboxEnv({ HAIKU_ONLY: 'off' });
  const other = await device('someoneelse');
  await send(env, other, 'GET', '/v1/account');
  assert.equal((await send(env, other, 'POST', '/v1/checkout', { item: 'pack' })).status, 200);
  assert.deepEqual((await send(env, other, 'GET', '/v1/account')).json.sells, ['pack10', 'pack', 'plan']);
});

test('TEST_BUYERS takes up to 20 account ids, or nothing, and is set live through the admin settings', async () => {
  const ids = (n: number) => Array.from({ length: n }, (_, i) => `acct_${i}`).join(',');
  for (const good of ['tester', 'a,b', ' a , b ', '', ids(TEST_BUYERS_MAX), `${'x'.repeat(64)}`]) assert.deepEqual(parseSettingChanges({ TEST_BUYERS: good }), { TEST_BUYERS: good.trim() }, JSON.stringify(good));
  for (const bad of [ids(TEST_BUYERS_MAX + 1), 'a b', 'a;b', ',', 'a,,b', 'a,', 'x'.repeat(65), 'ünï', 'a/b']) assert.equal(typeof parseSettingChanges({ TEST_BUYERS: bad }), 'string', JSON.stringify(bad));
  assert.deepEqual(parseSettingChanges({ TEST_BUYERS: null }), { TEST_BUYERS: null });

  const ADMIN_TOKEN = 'admin-token-for-tests-0123456789';
  const env = sandboxEnv({ ADMIN_TOKEN, TEST_BUYERS: undefined });
  const set = async (body: unknown) =>
    (await worker.fetch(new Request('https://allowance.test/v1/admin/settings', { method: 'POST', headers: { authorization: `Bearer ${ADMIN_TOKEN}` }, body: JSON.stringify(body) }), env)).status;
  const dev = await device('tester');
  await send(env, dev, 'GET', '/v1/account');
  assert.equal((await send(env, dev, 'POST', '/v1/checkout', { item: 'pack' })).status, 403, 'nobody listed by default');
  assert.equal(await set({ TEST_BUYERS: 'tester' }), 200);
  assert.equal((await send(env, dev, 'POST', '/v1/checkout', { item: 'pack' })).status, 200, 'a setting needs no deploy');
  assert.equal(await set({ TEST_BUYERS: 'bad id' }), 400);
  assert.equal(await set({ TEST_BUYERS: '' }), 200);
  assert.equal((await send(env, dev, 'POST', '/v1/checkout', { item: 'pack' })).status, 403, 'an empty list lists nobody');
});

test('a plan renewal is a recurring payment: it credits its level once per period, and a subscription update changes no credits or period', async () => {
  const env = payEnv();
  const dev = await device('renewer');
  await send(env, dev, 'GET', '/v1/account');
  const level = creditsToNano(1500, 3);
  const p1 = Date.now() + 30 * DAY;
  await deliver(env, completed('txn_first', 'renewer', [{ price: 'pri_plan' }], { subscription_id: 'sub_r', billing_period: { ends_at: iso(p1) } }));
  assert.equal((await ledger(env, 'renewer')).paidNano, level);

  // Paddle sends subscription.updated for the new period too; only the payment credits.
  await deliver(env, subscription('subscription.updated', 'sub_r', 'renewer', 'active', { current_billing_period: { ends_at: iso(p1 + 30 * DAY) } }));
  const afterUpdate = await ledger(env, 'renewer');
  assert.deepEqual([afterUpdate.paidNano, afterUpdate.plan!.periodEnd], [level, p1], 'a status event adds no credits and does not move the period');

  paddleReply = () => ({ data: { id: 'sub_r', custom_data: { allowance_account: 'renewer' } } });
  const p2 = p1 + 30 * DAY;
  const renewal = completed('txn_renew2', null, [{ price: 'pri_plan' }], { subscription_id: 'sub_r', origin: 'subscription_recurring', billing_period: { ends_at: iso(p2) } });
  await deliver(env, renewal);
  await deliver(env, renewal);
  const renewed = await ledger(env, 'renewer');
  assert.deepEqual([renewed.paidNano, renewed.plan!.periodEnd], [2 * level, p2], 'the period pays once however often Paddle delivers it');
  await deliver(env, subscription('subscription.updated', 'sub_r', 'renewer', 'active'));
  assert.equal((await ledger(env, 'renewer')).paidNano, 2 * level);

  await deliver(env, { ...renewal, data: { ...renewal.data, id: 'txn_renew3', billing_period: { ends_at: iso(p2 + 30 * DAY) } } });
  assert.equal((await ledger(env, 'renewer')).paidNano, 3 * level, 'the next period pays again');
});

test('past_due keeps the plan, a scheduled cancel waits for the period, and canceled ends the perks but keeps the credits', async () => {
  const env = payEnv();
  const dev = await device('lapsing');
  await send(env, dev, 'GET', '/v1/account');
  const end = Date.now() + 10 * DAY;
  await deliver(env, completed('txn_l', 'lapsing', [{ price: 'pri_plan' }], { subscription_id: 'sub_l', billing_period: { ends_at: iso(end) } }));
  const level = creditsToNano(1500, 3);
  const onPlan = async () => (await send(env, dev, 'POST', '/v1/runs', {})).json.onPlan === true;

  await deliver(env, subscription('subscription.past_due', 'sub_l', 'lapsing', 'past_due'));
  assert.equal(await onPlan(), true, 'a failed card does not end the plan');
  assert.equal((await send(env, dev, 'GET', '/v1/account')).json.plan !== undefined, true);

  // Paddle retries the card for a while: the plan outlasts its period by the grace, then stops, with credits kept.
  await patch(env, 'lapsing', { plan: { subId: 'sub_l', periodEnd: Date.now() - 1 * DAY } });
  assert.equal(await onPlan(), true, 'inside the grace after the period');
  await patch(env, 'lapsing', { plan: { subId: 'sub_l', periodEnd: Date.now() - 4 * DAY } });
  assert.equal(await onPlan(), false, 'past the grace');
  assert.equal((await ledger(env, 'lapsing')).paidNano, level);

  // A scheduled cancel leaves the subscription active until its period ends; only the canceled event ends the perks.
  await patch(env, 'lapsing', { plan: { subId: 'sub_l', periodEnd: end } });
  await deliver(env, subscription('subscription.updated', 'sub_l', 'lapsing', 'active', { scheduled_change: { action: 'cancel', effective_at: iso(end) } }));
  assert.equal(await onPlan(), true);
  await deliver(env, subscription('subscription.canceled', 'sub_l', 'lapsing', 'canceled'));
  assert.equal(await onPlan(), false);
  const after = await send(env, dev, 'GET', '/v1/account');
  assert.deepEqual([after.json.plan, after.json.credits], [undefined, 1500], 'the credits stay');
  assert.equal((await ledger(env, 'lapsing')).paidNano, level);
});

test('a refund takes back only credits still there, never below zero, and a replay takes nothing from a later purchase', async () => {
  const env = payEnv();
  const dev = await device('spender');
  await send(env, dev, 'GET', '/v1/account');
  const full = creditsToNano(1000, 3);
  await deliver(env, completed('txn_s1', 'spender', [{ price: 'pri_pack10' }]));
  paddleReply = () => ({ data: { id: 'txn_s1', custom_data: { allowance_account: 'spender' }, details: { totals: { subtotal: '1000' } } } });
  await patch(env, 'spender', { paidNano: Math.round(full * 0.3) });

  await deliver(env, refund('adj_1', 'txn_s1', '500'));
  assert.equal((await ledger(env, 'spender')).paidNano, 0, 'half of 1,000 is 500 credits but only 300 were left');
  await deliver(env, refund('adj_1', 'txn_s1', '500'));
  assert.equal((await ledger(env, 'spender')).paidNano, 0);
  await deliver(env, refund('adj_2', 'txn_s1', '1000'));
  assert.equal((await ledger(env, 'spender')).paidNano, 0, 'a full refund of an already spent pack leaves zero, not a debt');

  await deliver(env, completed('txn_s2', 'spender', [{ price: 'pri_pack10' }]));
  await deliver(env, refund('adj_1', 'txn_s1', '500'));
  await deliver(env, refund('adj_2', 'txn_s1', '1000'));
  assert.equal((await ledger(env, 'spender')).paidNano, full, 'redelivered refunds take nothing from a pack bought since');

  paddleReply = () => ({ data: { id: 'txn_s2', custom_data: { allowance_account: 'spender' }, details: { totals: { subtotal: '1000' } } } });
  await deliver(env, refund('adj_3', 'txn_s2', '250'));
  assert.equal((await ledger(env, 'spender')).paidNano, full - Math.round(full / 4), 'a partial refund takes its share of the credits');
  await deliver(env, refund('adj_3', 'txn_s2', '250'));
  assert.equal((await ledger(env, 'spender')).paidNano, full - Math.round(full / 4));
});

test('refunds of a plan payment end the plan once together they return all of it, however many adjustments, and never sooner', async () => {
  const env = payEnv();
  const cases: [string, string[], boolean][] = [
    ['partial', ['400'], true],
    ['whole', ['1000'], false],
    ['fortysixty', ['400', '600'], false],
    ['fortyforty', ['400', '400'], true],
    ['thirds', ['333', '333', '334'], false],
    // 0.7 + 0.2 + 0.1 is 0.9999999999999999 in floating point, so only the epsilon lets it count as whole.
    ['sevenTwoOne', ['700', '200', '100'], false],
  ];
  for (const [who, parts, stays] of cases) {
    const dev = await device(who);
    await send(env, dev, 'GET', '/v1/account');
    await deliver(env, completed(`txn_${who}`, who, [{ price: 'pri_plan' }], { subscription_id: `sub_${who}`, billing_period: { ends_at: iso(Date.now() + 30 * DAY) } }));
    paddleReply = () => ({ data: { id: `txn_${who}`, custom_data: { allowance_account: who }, details: { totals: { subtotal: '1000' } } } });
    const onPlan = async () => (await send(env, dev, 'POST', '/v1/runs', {})).json.onPlan === true;
    for (const [n, returned] of parts.entries()) {
      await deliver(env, refund(`adj_${who}_${n}`, `txn_${who}`, returned));
      if (n < parts.length - 1) assert.equal(await onPlan(), true, `${who}: still running before the last part`);
    }
    assert.equal(await onPlan(), stays, who);
    // Replaying every adjustment changes neither the plan nor the credits.
    const credits = (await ledger(env, who)).paidNano;
    for (const [n, returned] of parts.entries()) await deliver(env, refund(`adj_${who}_${n}`, `txn_${who}`, returned));
    assert.equal(await onPlan(), stays, `${who}: after replays`);
    assert.equal((await ledger(env, who)).paidNano, credits, `${who}: replays take no more credits`);
  }
  // Replaying the first adjustment after the plan ended must not count it twice toward "all of it".
  const dev = await device('twice');
  await send(env, dev, 'GET', '/v1/account');
  await deliver(env, completed('txn_twice', 'twice', [{ price: 'pri_plan' }], { subscription_id: 'sub_twice', billing_period: { ends_at: iso(Date.now() + 30 * DAY) } }));
  paddleReply = () => ({ data: { id: 'txn_twice', custom_data: { allowance_account: 'twice' }, details: { totals: { subtotal: '1000' } } } });
  for (const id of ['adj_a', 'adj_a', 'adj_a']) await deliver(env, refund(id, 'txn_twice', '400'));
  assert.equal((await send(env, dev, 'POST', '/v1/runs', {})).json.onPlan, true, 'one 40% adjustment delivered three times is still 40%');
});

test('a replayed refund adjustment adds nothing to the refunded share, so a later fresh part is counted against the true total', async () => {
  const env = payEnv();
  const dev = await device('replayed');
  await send(env, dev, 'GET', '/v1/account');
  await deliver(env, completed('txn_replayed', 'replayed', [{ price: 'pri_plan' }], { subscription_id: 'sub_replayed', billing_period: { ends_at: iso(Date.now() + 30 * DAY) } }));
  paddleReply = () => ({ data: { id: 'txn_replayed', custom_data: { allowance_account: 'replayed' }, details: { totals: { subtotal: '1000' } } } });
  const onPlan = async () => (await send(env, dev, 'POST', '/v1/runs', {})).json.onPlan === true;
  const share = async () => (await ledger(env, 'replayed')).txns!.txn_replayed.refundedShare;

  await deliver(env, refund('adj_first', 'txn_replayed', '400'));
  await deliver(env, refund('adj_first', 'txn_replayed', '400'));
  assert.equal(await share(), 0.4, 'the replay is not counted');
  // 40% + 40% is 80%, still short of all of it; counting the replay too would make 120% and end the plan.
  await deliver(env, refund('adj_second', 'txn_replayed', '400'));
  assert.equal(await share(), 0.8);
  assert.equal(await onPlan(), true, 'two real 40% parts leave the plan running');
  await deliver(env, refund('adj_second', 'txn_replayed', '400'));
  assert.equal(await onPlan(), true, 'replaying the second part changes nothing either');
  await deliver(env, refund('adj_third', 'txn_replayed', '200'));
  assert.equal(await onPlan(), false, 'the last 20% completes the return and ends the plan');
});

test('a payment record with no running refunded share starts from what was already taken back, so the rest of the refund ends its plan', async () => {
  const env = payEnv();
  const dev = await device('legacy');
  await send(env, dev, 'GET', '/v1/account');
  await deliver(env, completed('txn_legacy', 'legacy', [{ price: 'pri_plan' }], { subscription_id: 'sub_legacy', billing_period: { ends_at: iso(Date.now() + 30 * DAY) } }));
  paddleReply = () => ({ data: { id: 'txn_legacy', custom_data: { allowance_account: 'legacy' }, details: { totals: { subtotal: '1000' } } } });
  // The record as it was stored with a 40% refund taken back and no running share.
  const txns = (await ledger(env, 'legacy')).txns!;
  const { nano, total, planSubId } = txns.txn_legacy;
  txns.txn_legacy = { nano, total, planSubId, takenBackNano: Math.round(nano * 0.4), adjustments: ['adj_before'] };
  await patch(env, 'legacy', { txns });
  const onPlan = async () => (await send(env, dev, 'POST', '/v1/runs', {})).json.onPlan === true;

  await deliver(env, refund('adj_after', 'txn_legacy', '600'));
  assert.equal(await onPlan(), false, 'the 40% before and the 60% after are all of it');
});

test('a plan with credits turns ads off through its period, Lite aside; a pack alone does not', async () => {
  const env = payEnv();
  const dev = await device('adfree');
  await send(env, dev, 'GET', '/v1/account');
  await deliver(env, completed('txn_ad1', 'adfree', [{ price: 'pri_pack25' }]));
  assert.equal((await send(env, dev, 'GET', '/v1/account')).json.adsOffUntil, undefined, 'a pack keeps ads on');
  const end = Date.now() + 30 * DAY;
  await deliver(env, completed('txn_ad2', 'adfree', [{ price: 'pri_plan' }], { subscription_id: 'sub_ad', billing_period: { ends_at: iso(end) } }));
  assert.equal((await send(env, dev, 'GET', '/v1/account')).json.adsOffUntil, iso(end));
  await deliver(env, subscription('subscription.canceled', 'sub_ad', 'adfree', 'canceled'));
  assert.equal((await send(env, dev, 'GET', '/v1/account')).json.adsOffUntil, undefined, 'a canceled plan brings ads back');
});
