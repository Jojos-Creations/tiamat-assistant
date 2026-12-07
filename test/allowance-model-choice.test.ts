/**
 * Who may pick the Assistant's model and effort on the allowance server: an account with bought tokens. Free and guest
 * accounts send the same choice and still run on Haiku at low effort, because the server, not the app, decides.
 */

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../server/allowance/src/worker.js';
import { b64url, mintSession, sha256Hex, signingString } from '../server/allowance/src/auth.js';
import type { Env } from '../server/allowance/src/env.js';
import { makeEnv, SECRET } from './allowance-fakes.js';
import { costNano } from '../server/allowance/src/prices.js';
import { MAX_TOKENS } from '../act/prompt.js';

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

/** What a purchase webhook will do once tokens are sold: add bought tokens to the account's ledger. */
async function credit(env: Env, account: string, usd: number) {
  const stub = env.ACCOUNTS.get(env.ACCOUNTS.idFromName(account));
  await stub.fetch(new Request('https://do/', { method: 'POST', body: JSON.stringify({ op: 'credit', nano: Math.round(usd * 1e9) }) }));
}

type Ledger = { adventures: number; paidNano?: number; reservedPaidNano?: number; reservedNano: number; spentTodayNano: number };
const ledger = async (env: Env, account: string) =>
  (await (env.ACCOUNTS as unknown as { storage(n: string): { get<T>(k: string): Promise<T | undefined> } }).storage(account).get<Ledger>('state'))!;
const pool = async (env: Env) =>
  (await (env.BUDGET as unknown as { storage(n: string): { get<T>(k: string): Promise<T | undefined> } }).storage('global').get<{ spentNano: number }>('state'))?.spentNano ?? 0;

const TURN = {
  goal: 'Find the opening hours',
  digest: { url: 'https://example.com/', title: 'Example', excerpt: 'A page.', elements: [{ ref: 'r1', role: 'link', name: 'Hours', visible: true, enabled: true }] },
  history: [],
};

let calls: Record<string, unknown>[] = [];
let nextType = 'click';
const realFetch = globalThis.fetch;
const realLog = console.log;
const USAGE = { input_tokens: 4_000, output_tokens: 300 };

beforeEach(() => {
  calls = [];
  nextType = 'click';
  console.log = () => {};
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    calls.push(JSON.parse(String(init?.body)));
    const body = { type: 'message', stop_reason: 'tool_use', content: [{ type: 'tool_use', input: { type: nextType, ref: 'r1' } }], usage: USAGE };
    return new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  console.log = realLog;
});

const OPUS_HIGH = { model: 'claude-opus-5-5', effort: 'high' };
const effortOf = (body: Record<string, unknown>) => (body.output_config as { effort: string }).effort;

test('a free account asking for Opus at high effort still runs on Haiku at low effort, and uses a free adventure', async () => {
  const env = makeEnv({ WELCOME_ADVENTURES: '5' });
  const dev = await device('free1');
  const run = await send(env, dev, 'POST', '/v1/runs', { mode: 'fast', ...OPUS_HIGH });
  assert.equal(run.status, 200, run.text);
  assert.deepEqual([run.json.paid, run.json.model, run.json.effort, run.json.adventuresLeft], [false, 'claude-haiku-5-5', 'low', 4]);
  const turn = await send(env, dev, 'POST', '/v1/turns', { runId: run.json.runId, fallback: false, turn: TURN });
  assert.equal(turn.status, 200, turn.text);
  assert.equal(calls[0]!.model, 'claude-haiku-5-5');
  assert.equal(effortOf(calls[0]!), 'low');
  assert.ok((await pool(env)) > 0, 'a free turn is drawn from the free pool');
  assert.equal((await send(env, dev, 'GET', '/v1/account')).json.paid, false);
});

test('a guest asking for a model is held to the default too', async () => {
  const env = makeEnv({ GUEST_DAILY_CAP_USD: '1' });
  const dev = await device('guest1');
  // A guest ledger, as POST /v1/profile leaves it.
  await (env.ACCOUNTS as unknown as { storage(n: string): { put(k: string, v: unknown): Promise<void> } })
    .storage('guest1')
    .put('state', { adventures: 3, welcomed: true, runs: {}, day: '', spentTodayNano: 0, reservedNano: 0, guest: true });
  const run = await send(env, dev, 'POST', '/v1/runs', OPUS_HIGH);
  assert.deepEqual([run.json.paid, run.json.model], [false, 'claude-haiku-5-5']);
  await send(env, dev, 'POST', '/v1/turns', { runId: run.json.runId, fallback: false, turn: TURN });
  assert.equal(calls[0]!.model, 'claude-haiku-5-5');
  assert.equal(effortOf(calls[0]!), 'low');
});

test('with bought tokens the same account gets its choice, billed to the tokens, not to adventures or the free pool', async () => {
  const env = makeEnv({ WELCOME_ADVENTURES: '5' });
  const dev = await device('buyer1');
  // Negative control: before buying, the choice is ignored.
  const before = await send(env, dev, 'POST', '/v1/runs', OPUS_HIGH);
  assert.equal(before.json.model, 'claude-haiku-5-5');

  await credit(env, 'buyer1', 2);
  assert.equal((await send(env, dev, 'GET', '/v1/account')).json.paid, true);
  const run = await send(env, dev, 'POST', '/v1/runs', OPUS_HIGH);
  assert.deepEqual([run.json.paid, run.json.model, run.json.effort, run.json.adventuresLeft], [true, 'claude-opus-5-5', 'high', 4], 'no free adventure used');
  const poolBefore = await pool(env);
  const turn = await send(env, dev, 'POST', '/v1/turns', { runId: run.json.runId, fallback: false, turn: TURN });
  assert.equal(turn.status, 200, turn.text);
  assert.equal(calls[0]!.model, 'claude-opus-5-5');
  assert.equal(effortOf(calls[0]!), 'high');
  const s = await ledger(env, 'buyer1');
  assert.equal(s.paidNano, 2e9 - costNano('claude-opus-5-5', USAGE.input_tokens, USAGE.output_tokens), 'the billed cost comes off the tokens');
  assert.equal(s.reservedPaidNano, 0, 'the reservation is released');
  assert.equal(await pool(env), poolBefore, 'the free pool is not charged');

  // A paid run that names nothing gets the paid default, Sonnet at low effort, still on the tokens.
  const plain = await send(env, dev, 'POST', '/v1/runs', {});
  assert.deepEqual([plain.json.paid, plain.json.model, plain.json.effort, plain.json.adventuresLeft], [true, 'claude-sonnet-5-5', 'low', 4]);
});

test('a paid turn is refused before Anthropic when the tokens left cannot cover its worst case', async () => {
  const env = makeEnv();
  const dev = await device('buyer2');
  // Enough for a Haiku turn's worst case, not an Opus one's.
  await credit(env, 'buyer2', 0.05);
  const opus = await send(env, dev, 'POST', '/v1/runs', OPUS_HIGH);
  const refused = await send(env, dev, 'POST', '/v1/turns', { runId: opus.json.runId, fallback: false, turn: TURN });
  assert.equal(refused.status, 403);
  assert.match(refused.text, /paid_tokens_used/);
  assert.equal(calls.length, 0);
  assert.ok(costNano('claude-opus-5-5', 0, MAX_TOKENS) > 0.05e9, 'the refusal is the worst case, not a broken price');
  const haiku = await send(env, dev, 'POST', '/v1/runs', { model: 'claude-haiku-5-5' });
  assert.equal((await send(env, dev, 'POST', '/v1/turns', { runId: haiku.json.runId, fallback: false, turn: TURN })).status, 200);
});

test('a paid Haiku run keeps its one Sonnet retry, a paid Sonnet run retries on Opus, and a paid Opus run has none', async () => {
  const env = makeEnv();
  const dev = await device('buyer3');
  await credit(env, 'buyer3', 5);
  const haiku = await send(env, dev, 'POST', '/v1/runs', { model: 'claude-haiku-5-5', effort: 'medium' });
  nextType = 'stuck';
  await send(env, dev, 'POST', '/v1/turns', { runId: haiku.json.runId, fallback: false, turn: TURN });
  const retry = await send(env, dev, 'POST', '/v1/turns', { runId: haiku.json.runId, fallback: true, turn: TURN });
  assert.equal(retry.status, 200, retry.text);
  assert.equal(calls[1]!.model, 'claude-sonnet-5-5');
  assert.equal(effortOf(calls[1]!), 'medium');

  const sonnet = await send(env, dev, 'POST', '/v1/runs', { model: 'claude-sonnet-5-5' });
  await send(env, dev, 'POST', '/v1/turns', { runId: sonnet.json.runId, fallback: false, turn: TURN });
  const up = await send(env, dev, 'POST', '/v1/turns', { runId: sonnet.json.runId, fallback: true, turn: TURN });
  assert.equal(up.status, 200, up.text);
  assert.deepEqual([calls[2]!.model, calls[3]!.model], ['claude-sonnet-5-5', 'claude-opus-5-5']);
  calls = [];

  const opus = await send(env, dev, 'POST', '/v1/runs', OPUS_HIGH);
  await send(env, dev, 'POST', '/v1/turns', { runId: opus.json.runId, fallback: false, turn: TURN });
  assert.equal(calls[0]!.model, 'claude-opus-5-5');
  const none = await send(env, dev, 'POST', '/v1/turns', { runId: opus.json.runId, fallback: true, turn: TURN });
  assert.equal(none.status, 403);
  assert.match(none.text, /no_fallback/);
});

test('a model or effort outside the app list is refused, paid or not', async () => {
  const env = makeEnv();
  const dev = await device('buyer4');
  await send(env, dev, 'GET', '/v1/account');
  await credit(env, 'buyer4', 5);
  for (const bad of [{ model: 'claude-fable-5-1' }, { model: 'gpt-9' }, { effort: 'max' }, { effort: 'xhigh' }, { model: 42 }]) {
    const r = await send(env, dev, 'POST', '/v1/runs', bad);
    assert.equal(r.status, 400, JSON.stringify(bad));
  }
  assert.equal((await ledger(env, 'buyer4')).adventures, 25, 'a refused run uses nothing');
});
