/**
 * Lite paid from credits (POST /v1/lite): a month of unlimited Haiku taken from bought credits only, stacking on the
 * Haiku time held, and renewed at the first run or balance check after it ends, only while the person has renewal on.
 */

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../server/allowance/src/worker.js';
import { b64url, hmacHex, mintSession, sha256Hex, signingString } from '../server/allowance/src/auth.js';
import type { Env } from '../server/allowance/src/env.js';
import { makeEnv, SECRET } from './allowance-fakes.js';
import { adsOffUntil, applyPurchase, applyRefund, type BillingState, creditsToNano } from '../server/allowance/src/billing.js';
import { registerAllowanceBuyHandlers } from '../main/ipc/allowance-buy-handlers.js';
import { creditsOf } from '../main/electron/allowance-credits.js';
import { liteMessage } from '../renderer/LiteSection.js';

const DAY = 86_400_000;
const MONTH = 30 * DAY;
const WEBHOOK_SECRET = 'pdl_ntfset_test_secret';

interface Device {
  token: string;
  priv: CryptoKey;
}

async function device(account: string): Promise<Device> {
  const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  const pub = b64url(await crypto.subtle.exportKey('raw', pair.publicKey));
  return { token: await mintSession(SECRET, account, pub, 3600), priv: pair.privateKey };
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
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

async function deliverPack(env: Env, id: string, account: string) {
  const raw = JSON.stringify({
    event_type: 'transaction.completed',
    data: { id, status: 'completed', custom_data: { product: 'browser', allowance_account: account }, items: [{ price: { id: 'pri_pack10' }, quantity: 1 }], details: { totals: { subtotal: '1000' } } },
  });
  const ts = String(Math.floor(Date.now() / 1000));
  const h1 = await hmacHex(WEBHOOK_SECRET, `${ts}:${raw}`);
  const res = await worker.fetch(new Request('https://allowance.test/v1/paddle', { method: 'POST', headers: { 'paddle-signature': `ts=${ts};h1=${h1}` }, body: raw }), env);
  assert.equal(res.status, 200);
}

type State = { paidNano?: number; bonusNano?: number; haikuUntil?: number; liteAutoRenew?: boolean; liteUntil?: number; packAdsOffUntil?: number };
const storage = (env: Env, account: string) =>
  (env.ACCOUNTS as unknown as { storage(n: string): { get<T>(k: string): Promise<T | undefined>; put(k: string, v: unknown): Promise<void> } }).storage(account);
const ledger = async (env: Env, account: string) => (await storage(env, account).get<State>('state'))!;
const patch = async (env: Env, account: string, over: Partial<State>) => storage(env, account).put('state', { ...(await ledger(env, account)), ...over });

const liteEnv = (over: Partial<Env> = {}) =>
  makeEnv({
    PADDLE_CATALOG: JSON.stringify({ pack10: { price: 'pri_pack10', credits: 1000 } }),
    PADDLE_WEBHOOK_SECRET: WEBHOOK_SECRET,
    PADDLE_API_KEY: 'pdl_sdbx_apikey_test',
    PADDLE_API_BASE: 'https://paddle.test',
    CREDIT_MARKUP: '3',
    LITE_MONTH_CREDITS: '400',
    ...over,
  });

const realFetch = globalThis.fetch;
const realLog = console.log;
beforeEach(() => {
  console.log = () => {};
  globalThis.fetch = (async () => new Response(JSON.stringify({ data: {} }), { status: 200 })) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  console.log = realLog;
});

test('a Lite month costs LITE_MONTH_CREDITS of bought credits, adds 30 days of Haiku, and stacks on the time held', async () => {
  const env = liteEnv();
  const dev = await device('liteone');
  await send(env, dev, 'GET', '/v1/account');
  await deliverPack(env, 'txn_l1', 'liteone');
  const t0 = Date.now();
  const r = await send(env, dev, 'POST', '/v1/lite', { buy: true });
  assert.equal(r.status, 200);
  assert.deepEqual([r.json.credits, r.json.liteMonthCredits], [600, 400]);
  const s1 = await ledger(env, 'liteone');
  assert.equal(s1.paidNano, creditsToNano(1000, 3) - creditsToNano(400, 3));
  assert.ok(Math.abs(s1.haikuUntil! - (t0 + MONTH)) < 60_000);
  await send(env, dev, 'POST', '/v1/lite', { buy: true });
  assert.equal((await ledger(env, 'liteone')).haikuUntil, s1.haikuUntil! + MONTH, 'a second month stacks');
  const run = await send(env, dev, 'POST', '/v1/runs', {});
  assert.deepEqual([run.json.onPlan, run.json.model], [true, 'claude-haiku-5-5'], 'Lite runs Haiku as the plan does');
});

test('bonus credits never pay for Lite, and a short balance is refused with nothing taken', async () => {
  const env = liteEnv();
  const dev = await device('litebonus');
  await send(env, dev, 'GET', '/v1/account');
  await patch(env, 'litebonus', { paidNano: 0, bonusNano: creditsToNano(5000, 3) });
  const r = await send(env, dev, 'POST', '/v1/lite', { buy: true });
  assert.deepEqual([r.status, r.json.error], [403, 'paid_tokens_used']);
  const s = await ledger(env, 'litebonus');
  assert.deepEqual([s.bonusNano, s.haikuUntil], [creditsToNano(5000, 3), undefined]);

  await patch(env, 'litebonus', { paidNano: creditsToNano(399, 3) });
  assert.equal((await send(env, dev, 'POST', '/v1/lite', { buy: true })).json.error, 'paid_tokens_used', 'one credit short');
});

test('renewal runs only when turned on, at the first run or balance check after the month ends, and only from bought credits', async () => {
  const env = liteEnv();
  const dev = await device('literenew');
  await send(env, dev, 'GET', '/v1/account');
  await deliverPack(env, 'txn_l2', 'literenew');
  await send(env, dev, 'POST', '/v1/lite', { buy: true });
  const lapsed = Date.now() - 1000;

  await patch(env, 'literenew', { haikuUntil: lapsed });
  await send(env, dev, 'GET', '/v1/account');
  assert.equal((await ledger(env, 'literenew')).haikuUntil, lapsed, 'renewal off: nothing renews');

  const on = await send(env, dev, 'POST', '/v1/lite', { autoRenew: true });
  assert.deepEqual([on.status, on.json.liteAutoRenew], [200, true]);
  const before = (await ledger(env, 'literenew')).paidNano!;
  const t0 = Date.now();
  await send(env, dev, 'POST', '/v1/runs', {});
  const after = await ledger(env, 'literenew');
  assert.equal(after.paidNano, before - creditsToNano(400, 3));
  assert.ok(Math.abs(after.haikuUntil! - (t0 + MONTH)) < 60_000, 'renewed from now, not from the lapsed end');
  await send(env, dev, 'GET', '/v1/account');
  assert.equal((await ledger(env, 'literenew')).paidNano, after.paidNano, 'a live month is not renewed again');

  await patch(env, 'literenew', { haikuUntil: lapsed, paidNano: 0, bonusNano: creditsToNano(5000, 3) });
  await send(env, dev, 'GET', '/v1/account');
  assert.deepEqual([(await ledger(env, 'literenew')).haikuUntil, (await ledger(env, 'literenew')).bonusNano], [lapsed, creditsToNano(5000, 3)], 'bonus credits never renew it');

  assert.equal((await send(env, dev, 'POST', '/v1/lite', { autoRenew: false })).json.liteAutoRenew, undefined, 'off is left out');
  assert.equal((await ledger(env, 'literenew')).liteAutoRenew, false);
});

test('Lite is refused when not sold, to a guest, and for a body that asks for nothing', async () => {
  const off = liteEnv({ LITE_MONTH_CREDITS: '0' });
  const dev = await device('litenone');
  await send(off, dev, 'GET', '/v1/account');
  assert.deepEqual([(await send(off, dev, 'POST', '/v1/lite', { buy: true })).json.error], ['not_selling']);
  const env = liteEnv();
  await send(env, dev, 'GET', '/v1/account');
  assert.equal((await send(env, dev, 'POST', '/v1/lite', {})).json.error, 'bad_lite');
  assert.equal((await send(env, dev, 'POST', '/v1/lite', { buy: 'yes' })).json.error, 'bad_lite');
  assert.equal((await send(env, dev, 'GET', '/v1/account')).json.liteMonthCredits, 400);
});

test('the app passes Lite items through IPC as one, reads the Lite fields, and words the price', async () => {
  const handlers: Record<string, (...a: unknown[]) => unknown> = {};
  const bought: unknown[] = [];
  registerAllowanceBuyHandlers({ handle: (ch: string, fn: (...a: unknown[]) => unknown) => void (handlers[ch] = fn) } as never, { buy: async (item, n) => void bought.push([item, n]) });
  await handlers['allowance:buy']({}, 'lite', undefined);
  await handlers['allowance:buy']({}, 'lite-renew-on', 7);
  await handlers['allowance:buy']({}, 'lite-quarter', 3);
  await handlers['allowance:buy']({}, 'lite-year', undefined);
  assert.deepEqual(bought, [['lite', 1], ['lite-renew-on', 1], ['lite-quarter', 1], ['lite-year', 1]], 'Lite by card buys one subscription');
  assert.throws(() => handlers['allowance:buy']({}, 'lite-forever', 1), /not on sale/);

  const c = creditsOf({ credits: 1000, liteMonthCredits: 400, liteAutoRenew: true });
  assert.deepEqual([c.liteMonthCredits, c.liteAutoRenew], [400, true]);
  const base = { signedIn: true, liteMonthCredits: 400 } as never;
  assert.match(liteMessage(base), /^Unlimited Haiku for a month costs 400 credits \(\$4\.00\) of bought credits; bonus credits can't pay for it\.$/);
  assert.match(liteMessage({ ...(base as object), liteAutoRenew: true } as never), /renews each month/);
});

test('packs keep ads unless a promotion runs; Lite turns ads off for as long as its Haiku time lasts', async () => {
  const env = liteEnv({ PACK_HAIKU_DAYS: '90' });
  const dev = await device('liteads');
  await send(env, dev, 'GET', '/v1/account');
  await deliverPack(env, 'txn_ads1', 'liteads');
  assert.equal((await send(env, dev, 'GET', '/v1/account')).json.adsOffUntil, undefined, 'a pack keeps ads on');

  env.PACK_ADS_OFF_DAYS = '30';
  const t0 = Date.now();
  await deliverPack(env, 'txn_ads2', 'liteads');
  const during = Date.parse(String((await send(env, dev, 'GET', '/v1/account')).json.adsOffUntil));
  assert.ok(Math.abs(during - (t0 + 30 * DAY)) < 60_000, 'a pack bought in the promotion turns ads off for its 30 days');
  env.PACK_ADS_OFF_DAYS = '0';
  assert.equal(Date.parse(String((await send(env, dev, 'GET', '/v1/account')).json.adsOffUntil)), during, 'and keeps them after it ends');

  await patch(env, 'liteads', { packAdsOffUntil: Date.now() - 1 });
  const bought = await send(env, dev, 'POST', '/v1/lite', { buy: true });
  assert.equal(bought.json.adsOffUntil, new Date((await ledger(env, 'liteads')).haikuUntil!).toISOString(), 'Lite: to the end of the Haiku time its month joined');
  await patch(env, 'liteads', { liteUntil: Date.now() - 1 });
  assert.equal((await send(env, dev, 'GET', '/v1/account')).json.adsOffUntil, undefined, 'and ads come back when it ends');
});

test('a refund takes back its share of a promotion pack\'s ad-free days, once per adjustment, never another pack\'s', () => {
  const now = Date.parse('2027-01-01T00:00:00Z');
  const s: BillingState = {};
  for (const txnId of ['txn_a', 'txn_b']) applyPurchase(s, { txnId, packNano: 1000, total: 2500, adsOffMs: 30 * DAY }, now);
  assert.equal(s.packAdsOffUntil, now + 60 * DAY, 'two packs stack');
  applyRefund(s, 'txn_a', 'adj_1', 0.5);
  assert.equal(s.packAdsOffUntil, now + 45 * DAY, 'half of pack A');
  applyRefund(s, 'txn_a', 'adj_1', 0.5);
  assert.equal(s.packAdsOffUntil, now + 45 * DAY, 'the same adjustment again takes nothing');
  applyRefund(s, 'txn_a', 'adj_2', 1);
  assert.equal(s.packAdsOffUntil, now + 30 * DAY, 'a full refund takes the rest of pack A, and only pack A');
  assert.equal(adsOffUntil(s, now), now + 30 * DAY);
  applyRefund(s, 'txn_b', 'adj_3', 1);
  assert.equal(adsOffUntil(s, now), undefined, 'with both refunded, ads are back');
});

test('the app offers Lite by card only for what the server sells, and not while a plan is live', async () => {
  const { liteCardChoices } = await import('../renderer/LiteByCard.js');
  const base = { configured: true, signedIn: true, adventuresLeft: 3, providers: [] as Array<'apple' | 'google' | 'email'> };
  assert.deepEqual(creditsOf({ sells: ['pack', 'lite-year', 7] }).sells, ['pack', 'lite-year']);
  assert.deepEqual(liteCardChoices({ ...base, sells: ['pack', 'lite-year'] }).map((c) => c.item), ['lite-year']);
  assert.deepEqual(liteCardChoices({ ...base, sells: ['lite-quarter', 'lite-year'], planRenews: '2027-01-01T00:00:00.000Z' }), []);
  assert.deepEqual(liteCardChoices({ ...base, signedIn: false, sells: ['lite-year'] }), []);
});
