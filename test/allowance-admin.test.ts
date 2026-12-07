/**
 * What the owner changes on the allowance server without a deploy: run-time settings (the free model, caps, the alpha)
 * within hard limits, promo codes people type into the one code field, and the model choice the alpha opens for its
 * most active testers.
 */

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../server/allowance/src/worker.js';
import { b64url, mintSession, sha256Hex, signingString } from '../server/allowance/src/auth.js';
import type { Env } from '../server/allowance/src/env.js';
import { makeEnv, SECRET } from './allowance-fakes.js';
import { applySettings, parseSettingChanges } from '../server/allowance/src/settings.js';
import { parsePromo } from '../server/allowance/src/promos.js';

const ADMIN_TOKEN = 'admin-token-for-tests-0123456789';
const HAIKU = 'claude-haiku-5-5';
const SONNET = 'claude-sonnet-5-5';
const OPUS = 'claude-opus-5-5';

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
  const text = await res.text();
  return { status: res.status, text, json: JSON.parse(text) as Record<string, unknown> };
}

async function admin(env: Env, method: 'GET' | 'POST', path: string, body?: unknown, token = ADMIN_TOKEN) {
  const res = await worker.fetch(
    new Request(`https://allowance.test${path}`, {
      method,
      headers: { authorization: `Bearer ${token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    env,
  );
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

const TURN = {
  goal: 'Find the opening hours',
  digest: { url: 'https://example.com/', title: 'Example', excerpt: 'A page.', elements: [{ ref: 'r1', role: 'link', name: 'Hours', visible: true, enabled: true }] },
  history: [],
};

let models: string[] = [];
let nextType = 'click';
const realFetch = globalThis.fetch;
const realLog = console.log;

beforeEach(() => {
  models = [];
  nextType = 'click';
  console.log = () => {};
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    models.push((JSON.parse(String(init?.body)) as { model: string }).model);
    const body = { type: 'message', stop_reason: 'tool_use', content: [{ type: 'tool_use', input: { type: nextType, ref: 'r1' } }], usage: { input_tokens: 2_000, output_tokens: 100 } };
    return new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  console.log = realLog;
});

/** Starts a run and takes one turn; answers the model the run started on and the one its turn called. */
async function oneTurn(env: Env, dev: Device, choice?: string) {
  const run = await send(env, dev, 'POST', '/v1/runs', choice ? { model: choice } : {});
  assert.equal(run.status, 200, run.text);
  const t = await send(env, dev, 'POST', '/v1/turns', { runId: run.json.runId, fallback: false, turn: TURN });
  assert.equal(t.status, 200, t.text);
  return { runId: run.json.runId as string, started: run.json.model, called: models.at(-1) };
}

test('the settings refuse anything outside their limits, so a slip cannot open the pool', () => {
  assert.deepEqual(parseSettingChanges({ FREE_MODEL: SONNET, DAILY_CAP_USD: 20, ALPHA_ENDS: null }), { FREE_MODEL: SONNET, DAILY_CAP_USD: '20', ALPHA_ENDS: null });
  for (const bad of [
    { DAILY_CAP_USD: '500' },
    { DAILY_CAP_USD: '-1' },
    { ACCOUNT_DAILY_CAP_USD: 'lots' },
    { FREE_MODEL: 'gpt-5' },
    { FREE_MODEL: 'none' },
    { FUNDED_TURNS: 'yes' },
    { CREDIT_MARKUP: '1' },
    { PADDLE_CATALOG: '{}' },
    { REFUND_SHARE: '1.5' },
    { EMAIL_DAILY_CAP: '101' },
    { ALPHA_ENDS: '2099-01-01' },
    {},
    [],
  ]) {
    assert.equal(typeof parseSettingChanges(bad), 'string', JSON.stringify(bad));
  }
  assert.equal(parseSettingChanges({ FREE_FALLBACK_MODEL: 'none' }).constructor, Object);
  const env = makeEnv();
  const applied = applySettings(env, { FREE_MODEL: SONNET, DAILY_CAP_USD: '9999', ALPHA_ENDS: '2020-01-01' });
  assert.equal(applied.FREE_MODEL, SONNET);
  assert.equal(applied.DAILY_CAP_USD, env.DAILY_CAP_USD, 'a stored value past its limit is ignored');
  assert.equal(applied.ALPHA_ENDS, '2020-01-01', 'a passed end day still ends the alpha');
});

test('only the admin token reaches the admin routes, and none at all while it is unset or short', async () => {
  for (const [token, given] of [
    [ADMIN_TOKEN, 'wrong-token-0123456789'],
    [undefined, ''],
    ['short', 'short'],
  ] as const) {
    const env = makeEnv(token ? { ADMIN_TOKEN: token } : {});
    assert.equal((await admin(env, 'GET', '/v1/admin/settings', undefined, given)).status, 401);
    assert.equal((await admin(env, 'POST', '/v1/admin/promos', { code: 'FREE10', adventures: 10, redeemBy: '2999-01-01', maxUses: 5 }, given)).status, 401);
  }
});

test('the free model changes without a deploy, reaches new runs only, and goes back to the deployed one', async () => {
  const env = makeEnv({ ADMIN_TOKEN });
  const dev = await device('free-model');
  assert.deepEqual(await oneTurn(env, dev).then((r) => [r.started, r.called]), [HAIKU, HAIKU]);
  const before = await send(env, dev, 'POST', '/v1/runs', {});

  const set = await admin(env, 'POST', '/v1/admin/settings', { FREE_MODEL: SONNET, FREE_FALLBACK_MODEL: 'none' });
  assert.equal(set.status, 200);
  assert.equal((set.json.now as Record<string, string>).FREE_MODEL, SONNET);
  assert.equal((set.json.log as unknown[]).length, 1);
  assert.deepEqual(await oneTurn(env, dev).then((r) => [r.started, r.called]), [SONNET, SONNET]);
  await send(env, dev, 'POST', '/v1/turns', { runId: before.json.runId, fallback: false, turn: TURN });
  assert.equal(models.at(-1), HAIKU, 'a run started before the change keeps its model');
  nextType = 'stuck';
  const stuck = await oneTurn(env, dev);
  const retry = await send(env, dev, 'POST', '/v1/turns', { runId: stuck.runId, fallback: true, turn: TURN });
  assert.equal(retry.json.error, 'no_fallback', '"none" turns the retry off');

  await admin(env, 'POST', '/v1/admin/settings', { FREE_MODEL: null, FREE_FALLBACK_MODEL: null });
  nextType = 'click';
  assert.equal((await oneTurn(env, dev)).called, HAIKU);
  assert.equal((await admin(env, 'POST', '/v1/admin/settings', { FREE_MODEL: 'gpt-5' })).status, 400);
});

test('the kill switch and the caps change without a deploy', async () => {
  const env = makeEnv({ ADMIN_TOKEN });
  const dev = await device('switch');
  await admin(env, 'POST', '/v1/admin/settings', { FUNDED_TURNS: 'off' });
  assert.equal((await send(env, dev, 'POST', '/v1/runs', {})).json.error, 'paused');
  await admin(env, 'POST', '/v1/admin/settings', { FUNDED_TURNS: 'on', ACCOUNT_DAILY_CAP_USD: '0.0001' });
  const run = await send(env, dev, 'POST', '/v1/runs', {});
  assert.equal((await send(env, dev, 'POST', '/v1/turns', { runId: run.json.runId, fallback: false, turn: TURN })).json.error, 'account_daily_cap');
  await admin(env, 'POST', '/v1/admin/settings', { ACCOUNT_DAILY_CAP_USD: null });
  assert.equal((await send(env, dev, 'POST', '/v1/turns', { runId: run.json.runId, fallback: false, turn: TURN })).status, 200);
});

test('a promo code adds adventures once per account, up to its use limit and its last day', async () => {
  const env = makeEnv({ ADMIN_TOKEN });
  const made = await admin(env, 'POST', '/v1/admin/promos', { code: 'LAUNCH-10', adventures: 10, redeemBy: '2999-01-01', maxUses: 2 });
  assert.deepEqual(made, { status: 200, json: { created: 'LAUNCH-10', worstCaseUsd: 1 } });
  assert.equal((await admin(env, 'POST', '/v1/admin/promos', { code: 'LAUNCH-10', adventures: 5, redeemBy: '2999-01-01', maxUses: 2 })).status, 409);
  assert.equal((await admin(env, 'POST', '/v1/admin/promos', { code: 'x', adventures: 5, redeemBy: '2999-01-01', maxUses: 2 })).status, 400);

  const [a, b, c] = await Promise.all(['promo-a', 'promo-b', 'promo-c'].map(device));
  const used = await send(env, a, 'POST', '/v1/codes', { code: 'LAUNCH-10' });
  assert.deepEqual(used.json, { promo: { adventures: 10 }, adventuresLeft: 35 });
  assert.equal((await send(env, a, 'POST', '/v1/codes', { code: 'LAUNCH-10' })).json.error, 'promo_used');
  assert.equal((await send(env, b, 'POST', '/v1/codes', { code: 'LAUNCH-10' })).status, 200, 'a second use by the same account was handed back');
  assert.equal((await send(env, c, 'POST', '/v1/codes', { code: 'LAUNCH-10' })).json.error, 'bad_code', 'two uses, then no more');
  const listed = (await admin(env, 'GET', '/v1/admin/promos')).json.promos as { code: string; uses: number }[];
  assert.deepEqual(listed.map((p) => [p.code, p.uses]), [['LAUNCH-10', 2]]);

  await admin(env, 'POST', '/v1/admin/promos', { code: 'OLD-ONE', adventures: 1, redeemBy: '2020-01-01', maxUses: 9 });
  assert.equal((await send(env, c, 'POST', '/v1/codes', { code: 'OLD-ONE' })).json.error, 'bad_code', 'past its last day');
});

test('a promo raises the daily cap on free runs until its end', async () => {
  const env = makeEnv({ ADMIN_TOKEN, ACCOUNT_DAILY_CAP_USD: '0.0001' });
  const dev = await device('raised');
  const run = await send(env, dev, 'POST', '/v1/runs', {});
  assert.equal((await send(env, dev, 'POST', '/v1/turns', { runId: run.json.runId, fallback: false, turn: TURN })).json.error, 'account_daily_cap');
  await admin(env, 'POST', '/v1/admin/promos', { code: 'BIG-DAY', dailyCapUsd: 2, capUntil: '2999-01-01', redeemBy: '2999-01-01', maxUses: 1 });
  const r = await send(env, dev, 'POST', '/v1/codes', { code: 'BIG-DAY' });
  assert.deepEqual(r.json.promo, { dailyCapUsd: 2, capEnds: '2999-01-02T00:00:00.000Z' });
  assert.equal((await send(env, dev, 'POST', '/v1/turns', { runId: run.json.runId, fallback: false, turn: TURN })).status, 200);
  assert.equal(typeof parsePromo({ code: 'NO-END', dailyCapUsd: 2, redeemBy: '2999-01-01', maxUses: 1 }), 'string', 'a raised cap needs its last day');
});

test('the code field still joins the alpha with an invite, and wrong codes share its daily try limit', async () => {
  const env = makeEnv({ ADMIN_TOKEN, ALPHA_INVITE_CODES: 'tester-one', ALPHA_ENDS: '2999-01-01' });
  const dev = await device('inviter');
  const joined = await send(env, dev, 'POST', '/v1/codes', { code: 'tester-one' });
  assert.equal(joined.json.alpha, true, joined.text);
  const guesser = await device('guesser');
  let last = '';
  for (let i = 0; i < 12; i++) last = (await send(env, guesser, 'POST', '/v1/codes', { code: `guess-${i}` })).json.error as string;
  assert.equal(last, 'too_many_invite_tries');
});

test('the alpha opens the model choice after enough finished runs, or with a promo, within the alpha cap', async () => {
  const env = makeEnv({ ADMIN_TOKEN, ALPHA_INVITE_CODES: 'tester-one, tester-two', ALPHA_ENDS: '2999-01-01', ALPHA_ACCOUNT_DAILY_CAP_USD: '100' });
  await admin(env, 'POST', '/v1/admin/settings', { ALPHA_STRONG_AFTER_RUNS: '2' });
  const dev = await device('busy-tester');
  await send(env, dev, 'POST', '/v1/codes', { code: 'tester-one' });
  assert.deepEqual((await oneTurn(env, dev, OPUS)).called, HAIKU, 'not yet');
  const acct = (await send(env, dev, 'GET', '/v1/account')).json;
  assert.deepEqual([acct.strongModels, acct.alphaRunsDone, acct.strongAfterRuns], [undefined, 0, 2]);

  nextType = 'done';
  const done = await oneTurn(env, dev);
  await send(env, dev, 'POST', '/v1/turns', { runId: done.runId, fallback: false, turn: TURN });
  await oneTurn(env, dev);
  nextType = 'click';
  assert.equal((await send(env, dev, 'GET', '/v1/account')).json.alphaRunsDone, 2, 'a run counts once, however many done turns');
  assert.equal((await send(env, dev, 'GET', '/v1/account')).json.strongModels, true);
  assert.deepEqual(await oneTurn(env, dev, OPUS).then((r) => [r.started, r.called]), [OPUS, OPUS]);
  assert.equal((await oneTurn(env, dev)).called, HAIKU, 'no choice keeps the free model');

  const picked = await device('picked-tester');
  assert.equal((await send(env, picked, 'POST', '/v1/codes', { code: 'tester-two' })).json.alpha, true, 'each invite is one person');
  await admin(env, 'POST', '/v1/admin/promos', { code: 'OPUS-PICK', alphaModels: true, redeemBy: '2999-01-01', maxUses: 3 });
  assert.deepEqual((await send(env, picked, 'POST', '/v1/codes', { code: 'OPUS-PICK' })).json.promo, { alphaModels: true });
  assert.equal((await oneTurn(env, picked, OPUS)).called, OPUS);

  await admin(env, 'POST', '/v1/admin/settings', { ALPHA_ACCOUNT_DAILY_CAP_USD: '0.0001' });
  const capped = await send(env, picked, 'POST', '/v1/runs', { model: OPUS });
  assert.equal((await send(env, picked, 'POST', '/v1/turns', { runId: capped.json.runId, fallback: false, turn: TURN })).json.error, 'account_daily_cap');

  const outsider = await device('not-in-alpha');
  await send(env, outsider, 'POST', '/v1/codes', { code: 'OPUS-PICK' });
  assert.equal((await oneTurn(env, outsider, OPUS)).called, HAIKU, 'outside the alpha the promo opens nothing');
});
