/**
 * The app's side of paid credits: addons/assistant/main/electron/allowance-client.ts reads the balance and ends runs against the real
 * server code in-process, addons/assistant/main/electron/allowance-credits.ts asks for a checkout, the buy IPC checks what the renderer
 * sends, and Settings words the balance as money.
 */

import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { createAllowanceClient } from '../main/electron/allowance-client.js';
import { checkoutUrl, creditsOf } from '../main/electron/allowance-credits.js';
import { setDailyLimit } from '../main/electron/allowance-daily-limit.js';
import { registerAllowanceDailyLimitHandlers } from '../main/ipc/allowance-daily-limit-handlers.js';
import { registerAllowanceBuyHandlers } from '../main/ipc/allowance-buy-handlers.js';
import { creditsLabel, creditsMessage } from '../renderer/CreditsSection.js';
import { dailyLimitLabel, dailyLimitMessage } from '../renderer/DailyLimit.js';
import { dearerModelWarning, isDearerModel, modelOptionLabel, priceLabel, runPrice } from '../act/run-price.js';
import worker from '../server/allowance/src/worker.js';
import { mintSession } from '../server/allowance/src/auth.js';
import { makeEnv, SECRET } from './allowance-fakes.js';

const realFetch = globalThis.fetch;
const realLog = console.log;
afterEach(() => {
  globalThis.fetch = realFetch;
  console.log = realLog;
});

async function setUp(account: string) {
  const env = makeEnv({
    PADDLE_CATALOG: JSON.stringify({ pack: { price: 'pri_pack', credits: 2500, maxQuantity: 4 } }),
    PADDLE_API_KEY: 'k',
    PADDLE_API_BASE: 'https://paddle.test',
    CHECKOUT_URL: 'https://allowance.test/checkout',
  });
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const pub = publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('base64url');
  const token = await mintSession(SECRET, account, pub, 3600);
  const fetchImpl = ((u: RequestInfo | URL, init?: RequestInit) => worker.fetch(new Request(String(u), init), env)) as typeof fetch;
  return { env, token, privateKey, fetchImpl };
}

test('the client reads credits from the account, and ending an unfinished paid run gives its cost back', async () => {
  console.log = () => {};
  const { env, token, privateKey, fetchImpl } = await setUp('appbuyer');
  const client = createAllowanceClient({ baseUrl: 'https://allowance.test', sessionToken: token, deviceKey: privateKey, fetchImpl });
  assert.deepEqual(await client.account(), { adventuresLeft: 25, paid: false, alpha: false, credits: 0, bonusCredits: 0, sells: ['pack'] });
  const stub = env.ACCOUNTS.get(env.ACCOUNTS.idFromName('appbuyer'));
  await stub.fetch(new Request('https://do/', { method: 'POST', body: JSON.stringify({ op: 'purchase', txnId: 'txn_a', packNano: 1e9, total: 300, now: Date.now() }) }));
  const paid = await client.account();
  assert.deepEqual([paid.paid, paid.credits], [true, 300], '$1 of model cost at 3x is 300 credits');
  assert.deepEqual([paid.dailyLimitCredits, paid.spentTodayCredits], [300, 0], 'with credits comes the daily limit');

  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ type: 'message', content: [{ type: 'tool_use', input: { type: 'stuck', ref: 'r1' } }], usage: { input_tokens: 1_000, output_tokens: 50 } }), {
      status: 200,
    })) as typeof fetch;
  const turn = { goal: 'goal', digest: { url: 'https://example.com/', title: 'E', excerpt: '', elements: [] }, history: [] };
  await client.fundedTurn(turn, { runId: 'local-1', fallback: false, timeoutMs: 5_000, choice: { model: 'claude-sonnet-5-5', effort: 'low' } });
  assert.ok((await client.account()).credits < 300, 'the turn was charged');
  await client.endRun('local-1', false);
  assert.equal((await client.account()).credits, 300, 'given back');
  await client.endRun('never-started', false);
});

test('checkoutUrl answers the server checkout address, and a refusal becomes a sentence', async () => {
  const { token, privateKey, fetchImpl } = await setUp('appshopper');
  globalThis.fetch = (async () => new Response(JSON.stringify({ data: { checkout: { url: 'https://allowance.test/checkout?_ptxn=txn_9' } } }), { status: 200 })) as typeof fetch;
  const opts = { baseUrl: 'https://allowance.test', sessionToken: token, deviceKey: privateKey, fetchImpl };
  assert.equal(await checkoutUrl(opts, 'pack', 3), 'https://allowance.test/checkout?_ptxn=txn_9');
  await assert.rejects(checkoutUrl(opts, 'plan-25', 1), /not on sale right now/);
});

test('creditsOf reads the balance and plan, and treats anything odd as none', () => {
  assert.deepEqual(creditsOf({ credits: 1234.9, bonusCredits: 500, plan: { renews: '2026-12-09T00:00:00.000Z', canceled: true } }), {
    credits: 1234,
    bonusCredits: 500,
    planRenews: '2026-12-09T00:00:00.000Z',
    planCanceled: true,
  });
  assert.deepEqual(creditsOf({ credits: -5, bonusCredits: 'x' }), { credits: 0, bonusCredits: 0 });
});

test('the buy IPC accepts a pack in quantities 1 to 4 and a plan level, and refuses anything else', async () => {
  let handler: ((e: unknown, ...a: unknown[]) => unknown) | undefined;
  const bought: unknown[] = [];
  registerAllowanceBuyHandlers({ handle: (_c: string, fn: (e: unknown, ...a: unknown[]) => unknown) => (handler = fn) } as never, {
    buy: async (item, n) => void bought.push([item, n]),
  });
  await handler!({}, 'pack', 4);
  await handler!({}, 'plan-25', 99);
  assert.deepEqual(bought, [['pack', 4], ['plan-25', 1]]);
  for (const [item, n] of [['pack', 5], ['pack', 0], ['pack', '2'], ['gold', 1], ['plan', 1], ['plan-', 1], ['plan-12345', 1], ['xplan-25', 1]] as const) assert.throws(() => handler!({}, item, n));
});

test('Settings words the balance as money and the plan in plain terms', () => {
  assert.equal(creditsLabel(1234), '1,234 credits ($12.34)');
  assert.equal(creditsLabel(1), '1 credit ($0.01)');
  const base = { configured: true, signedIn: true, adventuresLeft: 3, providers: [] as Array<'apple' | 'google' | 'email'> };
  assert.match(creditsMessage({ ...base, credits: 0 }), /^You have no credits\. .*never expire/);
  const onPlan = creditsMessage({ ...base, credits: 1800, bonusCredits: 500, planRenews: '2026-12-09T12:00:00.000Z' });
  assert.equal(
    onPlan,
    'You have 1,800 credits ($18.00). 500 of them are free bonus credits, used first, with no cash value. Your monthly plan renews Dec 9. Credits run the Assistant on the model you pick in Settings, and they never expire.',
  );
  assert.match(creditsMessage({ ...base, credits: 0, planRenews: '2026-12-09T12:00:00.000Z', planCanceled: true }), /Your monthly plan ends Dec 9\. /);
  assert.match(creditsMessage({ ...base, credits: 2500, haikuUntil: '2027-02-07T12:00:00.000Z' }), /^You have 2,500 credits \(\$25\.00\)\. You have unlimited Haiku until Feb 7\. Credits run/);
  assert.equal(creditsOf({ haikuUntil: '2027-02-07T12:00:00.000Z' }).haikuUntil, '2027-02-07T12:00:00.000Z');
  assert.equal(creditsOf({ haikuOnly: true }).haikuOnly, true);
  assert.equal(creditsOf({}).haikuOnly, undefined);
});

test('setDailyLimit saves the own daily limit on the server, and the balance then answers it', async () => {
  console.log = () => {};
  const { token, privateKey, fetchImpl } = await setUp('applimit');
  const opts = { baseUrl: 'https://allowance.test', sessionToken: token, deviceKey: privateKey, fetchImpl };
  const client = createAllowanceClient(opts);
  await client.account();
  await setDailyLimit(opts, 1000);
  assert.equal((await client.account()).dailyLimitCredits, 1000);
  await setDailyLimit(opts, 0);
  assert.equal((await client.account()).dailyLimitCredits, 0, '0 is no limit, not the default');
  await assert.rejects(setDailyLimit(opts, -3), /Choose a daily limit from the list/);
});

test('the daily limit IPC passes whole credits from 0 to 50,000 and refuses anything else', async () => {
  const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
  const set: unknown[] = [];
  registerAllowanceDailyLimitHandlers({ handle: (c: string, fn: (e: unknown, ...a: unknown[]) => unknown) => handlers.set(c, fn) } as never, {
    setDailyLimit: async (n) => void set.push(n),
  });
  const handler = handlers.get('allowance:daily-limit')!;
  await handler({}, 300);
  await handler({}, 0);
  assert.deepEqual(set, [300, 0]);
  for (const bad of [-1, 2.5, '300', 50_001, null]) assert.throws(() => handler({}, bad));
});

test('Settings words the daily limit and what credits paid today', () => {
  assert.equal(dailyLimitLabel(300), '$3 a day');
  assert.equal(dailyLimitLabel(250), '$2.50 a day');
  assert.equal(dailyLimitLabel(0), 'No daily limit');
  const base = { configured: true, signedIn: true, adventuresLeft: 3, providers: [] as Array<'apple' | 'google' | 'email'> };
  assert.equal(dailyLimitMessage(base), null, 'an older server says nothing, so nothing is shown');
  assert.match(dailyLimitMessage({ ...base, dailyLimitCredits: 300, spentTodayCredits: 42 })!, /^Spent today: \$0\.42 of \$3\. /);
  assert.match(dailyLimitMessage({ ...base, dailyLimitCredits: 0, spentTodayCredits: 0 })!, /no daily limit/);
});

test('the model picker shows what a run costs, and only dearer models ask first', () => {
  assert.equal(priceLabel(0.004), 'under 1¢');
  assert.equal(priceLabel(0.048), '5¢');
  assert.equal(priceLabel(3), '$3');
  const haiku = runPrice('claude-haiku-5-5', true)!;
  const opus = runPrice('claude-opus-5-5', true)!;
  assert.ok(opus.typical > haiku.typical * 10, 'Opus is far dearer than Haiku');
  assert.equal(opus.most, 6, "Opus's $2 run limit at the 3x markup");
  assert.equal(runPrice('claude-opus-5-5', false)!.most, 2, "on the person's own key it is Anthropic's price");
  assert.equal(runPrice('claude-unknown', true), null);
  assert.match(modelOptionLabel({ id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' }, true), /^Sonnet 5\.5 · about \d+¢ a run$/);
  assert.equal(modelOptionLabel({ id: 'claude-haiku-5-5', label: 'Haiku 5.5' }, true), 'Haiku 5.5 · under 1¢ a run');
  assert.deepEqual(['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'].map(isDearerModel), [false, true, true]);
  const warn = dearerModelWarning('claude-opus-5-5', true, 300);
  assert.match(warn, /^Opus 5\.5 costs about \d+¢ a run, about \d+ times as much as Haiku 5\.5, and one long run can cost up to \$6\./);
  assert.match(warn, /A \$25 pack is about [\d,]+ runs on it\./);
  assert.match(warn, /daily limit stops credit spending at \$3 a day/);
  assert.doesNotMatch(dearerModelWarning('claude-opus-5-5', false), /pack|daily limit/, 'own-key users are told nothing about credits');
});
