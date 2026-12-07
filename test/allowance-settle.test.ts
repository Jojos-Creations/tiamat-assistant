/**
 * How a funded turn's reservation is settled when the outcome is not a clean reply: an upstream that fails or answers
 * nonsense is charged in full, and a pool that cannot be reached still frees the account's reservation.
 */

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../server/allowance/src/worker.js';
import { b64url, mintSession, sha256Hex, signingString } from '../server/allowance/src/auth.js';
import type { Env } from '../server/allowance/src/env.js';
import { costNano, FUNDED_MODEL } from '../server/allowance/src/prices.js';
import { estimateInputTokens, parseFundedTurn } from '../server/allowance/src/validate.js';
import { MAX_TOKENS } from '../act/prompt.js';
import { makeEnv, SECRET } from './allowance-fakes.js';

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

const TURN = {
  goal: 'Find the opening hours',
  digest: { url: 'https://example.com/', title: 'Example', excerpt: 'A page.', elements: [{ ref: 'r1', role: 'link', name: 'Hours', visible: true, enabled: true }] },
  history: [],
};
/** What the server reserves for TURN on a free run: the same estimate it makes, at the model's full output. */
const RESERVE = costNano(FUNDED_MODEL, estimateInputTokens(parseFundedTurn({ runId: 'run-for-estimate', fallback: false, turn: TURN }).turn), MAX_TOKENS);

interface Ledger {
  spentTodayNano: number;
  reservedNano: number;
}
interface Pool {
  spentNano: number;
  reservedNano: number;
}
const ledgerOf = (env: ReturnType<typeof makeEnv>, account: string) => env.ACCOUNTS.storage(account).map.get('state') as Ledger;
const poolOf = (env: ReturnType<typeof makeEnv>) => env.BUDGET.storage('global').map.get('state') as Pool;

let upstream: () => Promise<Response> = async () => new Response('{}');
let upstreamCalls = 0;
const realFetch = globalThis.fetch;
const realLog = console.log;
beforeEach(() => {
  upstreamCalls = 0;
  console.log = () => {};
  globalThis.fetch = (async () => {
    upstreamCalls += 1;
    return upstream();
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  console.log = realLog;
});

async function startRun(env: Env, dev: Device): Promise<string> {
  const r = await send(env, dev, 'POST', '/v1/runs', {});
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.json.runId as string;
}

const unknownOutcomes: [string, () => Promise<Response>][] = [
  [
    'the connection drops',
    async () => {
      throw new TypeError('fetch failed');
    },
  ],
  [
    'the call times out',
    async () => {
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    },
  ],
  ['the reply is not JSON', async () => new Response('<html>502 Bad Gateway</html>', { status: 200 })],
  ['the reply has no usage', async () => new Response(JSON.stringify({ type: 'message', content: [] }), { status: 200 })],
];

unknownOutcomes.forEach(([when, fail], i) => {
  test(`a turn whose outcome is unknown because ${when} is charged its whole reservation`, async () => {
    const env = makeEnv();
    const account = `unknown-${i}`;
    const dev = await device(account);
    const runId = await startRun(env, dev);
    upstream = fail;
    const r = await send(env, dev, 'POST', '/v1/turns', { runId, fallback: false, turn: TURN });
    assert.ok(r.status === 503 || r.status === 422, JSON.stringify(r));
    assert.equal(upstreamCalls, 1);
    assert.equal(ledgerOf(env, account).spentTodayNano, RESERVE);
    assert.equal(ledgerOf(env, account).reservedNano, 0);
    assert.equal(poolOf(env).spentNano, RESERVE);
    assert.equal(poolOf(env).reservedNano, 0);
  });
});

test('an error Anthropic answered costs nothing, and a reply with usage costs what it says', async () => {
  const env = makeEnv();
  const dev = await device('measured');
  const runId = await startRun(env, dev);
  upstream = async () => new Response(JSON.stringify({ type: 'error', error: { message: 'overloaded' } }), { status: 529 });
  assert.equal((await send(env, dev, 'POST', '/v1/turns', { runId, fallback: false, turn: TURN })).status, 503);
  assert.equal(ledgerOf(env, 'measured').spentTodayNano, 0);
  assert.equal(poolOf(env).spentNano, 0);

  upstream = async () =>
    new Response(
      JSON.stringify({ type: 'message', stop_reason: 'tool_use', content: [{ type: 'tool_use', input: { type: 'click', ref: 'r1' } }], usage: { input_tokens: 1_000, output_tokens: 50 } }),
      { status: 200 },
    );
  assert.equal((await send(env, dev, 'POST', '/v1/turns', { runId, fallback: false, turn: TURN })).status, 200);
  const billed = costNano(FUNDED_MODEL, 1_000, 50);
  assert.ok(billed < RESERVE);
  assert.equal(ledgerOf(env, 'measured').spentTodayNano, billed);
  assert.equal(ledgerOf(env, 'measured').reservedNano, 0);
  assert.equal(poolOf(env).spentNano, billed);
  assert.equal(poolOf(env).reservedNano, 0);
});

test("a pool that cannot be reached frees the account's reservation and spends nothing", async () => {
  const env = makeEnv();
  const budget = env.BUDGET;
  let down = true;
  env.BUDGET = {
    idFromName: (n: string) => budget.idFromName(n),
    get: (id) => ({
      fetch: (r: Request) => {
        if (down) throw new Error('budget down');
        return budget.get(id).fetch(r);
      },
    }),
  };
  const dev = await device('poolless');
  const runId = await startRun(env, dev);
  await assert.rejects(send(env, dev, 'POST', '/v1/turns', { runId, fallback: false, turn: TURN }), /budget down/);
  assert.equal(upstreamCalls, 0);
  assert.equal(ledgerOf(env, 'poolless').reservedNano, 0);
  assert.equal(ledgerOf(env, 'poolless').spentTodayNano, 0);
  // With the pool back, the same run goes on: nothing of its cap is still held.
  down = false;
  upstream = async () =>
    new Response(
      JSON.stringify({ type: 'message', stop_reason: 'tool_use', content: [{ type: 'tool_use', input: { type: 'click', ref: 'r1' } }], usage: { input_tokens: 1_000, output_tokens: 50 } }),
      { status: 200 },
    );
  assert.equal((await send(env, dev, 'POST', '/v1/turns', { runId, fallback: false, turn: TURN })).status, 200);
});

test('a reservation left from an earlier day no longer counts against the account cap', async () => {
  const env = makeEnv({ ACCOUNT_DAILY_CAP_USD: '1' });
  const dev = await device('stale');
  const runId = await startRun(env, dev);
  const storage = env.ACCOUNTS.storage('stale').map;
  const state = storage.get('state') as Ledger & { day: string };
  storage.set('state', { ...state, day: '2000-01-01', reservedNano: 10 * RESERVE });
  upstream = async () =>
    new Response(
      JSON.stringify({ type: 'message', stop_reason: 'tool_use', content: [{ type: 'tool_use', input: { type: 'click', ref: 'r1' } }], usage: { input_tokens: 1_000, output_tokens: 50 } }),
      { status: 200 },
    );
  const r = await send(env, dev, 'POST', '/v1/turns', { runId, fallback: false, turn: TURN });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(ledgerOf(env, 'stale').reservedNano, 0);
});
