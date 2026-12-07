/**
 * server/allowance against in-memory Durable Objects and a mocked Anthropic API: no Cloudflare account, no key.
 */

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../server/allowance/src/worker.js';
import { b64url, mintSession, sha256Hex, signingString } from '../server/allowance/src/auth.js';
import type { Env } from '../server/allowance/src/env.js';
import { KEY, makeEnv, SECRET } from './allowance-fakes.js';
import { MAX_CALLS_BY_MODE } from '../server/allowance/src/ledger.js';
import { costNano } from '../server/allowance/src/prices.js';

interface Device {
  token: string;
  priv: CryptoKey;
}

async function device(accountId = 'acct1', ttl = 3600): Promise<Device> {
  const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  const pub = b64url(await crypto.subtle.exportKey('raw', pair.publicKey));
  return { token: await mintSession(SECRET, accountId, pub, ttl), priv: pair.privateKey };
}

async function send(
  env: Env,
  dev: Device,
  method: string,
  path: string,
  body?: unknown,
  opts: { time?: number; signer?: CryptoKey; nonce?: string } = {},
) {
  const bytes = new TextEncoder().encode(body === undefined ? '' : JSON.stringify(body));
  const time = String(opts.time ?? Date.now());
  const nonce = opts.nonce ?? crypto.randomUUID();
  const signed = signingString(method, path, time, nonce, await sha256Hex(bytes));
  const sig = await crypto.subtle.sign({ name: 'Ed25519' }, opts.signer ?? dev.priv, new TextEncoder().encode(signed));
  const req = new Request(`https://allowance.test${path}`, {
    method,
    headers: { authorization: `Bearer ${dev.token}`, 'x-sb-time': time, 'x-sb-nonce': nonce, 'x-sb-signature': b64url(sig) },
    ...(method === 'GET' ? {} : { body: bytes }),
  });
  const res = await worker.fetch(req, env);
  return { status: res.status, text: await res.text() };
}

const TURN = {
  goal: 'Find the opening hours',
  digest: {
    url: 'https://example.com/',
    title: 'Example',
    excerpt: 'A page.',
    elements: [{ ref: 'r1', role: 'link', name: 'Hours', visible: true, enabled: true }],
  },
  history: [],
};

let calls: { url: string; headers: Record<string, string>; body: Record<string, unknown> }[] = [];
let reply: (n: number) => { status: number; body: unknown } = () => ok('click');
let delayMs = 0;
let hold: Promise<void> | null = null;
let onUpstream: (() => void) | null = null;
const realFetch = globalThis.fetch;
const logs: string[] = [];
const realLog = console.log;

function ok(type: string, value?: string) {
  return {
    status: 200,
    body: {
      type: 'message',
      stop_reason: 'tool_use',
      content: [{ type: 'tool_use', input: { type, ref: 'r1', ...(value === undefined ? {} : { value }) } }],
      usage: { input_tokens: 4_000, output_tokens: 300 },
    },
  };
}

beforeEach(() => {
  calls = [];
  reply = () => ok('click');
  delayMs = 0;
  hold = null;
  onUpstream = null;
  logs.length = 0;
  console.log = (...a: unknown[]) => void logs.push(a.map(String).join(' '));
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    calls.push({ url: String(input), headers, body: JSON.parse(String(init?.body)) });
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    onUpstream?.();
    if (hold) await hold;
    const r = reply(calls.length);
    return new Response(JSON.stringify(r.body), { status: r.status });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  console.log = realLog;
});

async function startRun(env: Env, dev: Device): Promise<string> {
  const r = await send(env, dev, 'POST', '/v1/runs', {});
  assert.equal(r.status, 200, r.text);
  return JSON.parse(r.text).runId;
}

test('a turn without a run the account started is refused before Anthropic is called', async () => {
  const env = makeEnv();
  const dev = await device();
  const r = await send(env, dev, 'POST', '/v1/turns', { runId: '00000000-0000-0000-0000-000000000000', fallback: false, turn: TURN });
  assert.equal(r.status, 403);
  assert.match(r.text, /unknown_run/);
  // Another account's run is not this account's either.
  const other = await device('acct2');
  const runId = await startRun(env, other);
  const r2 = await send(env, dev, 'POST', '/v1/turns', { runId, fallback: false, turn: TURN });
  assert.equal(r2.status, 403);
  assert.equal(calls.length, 0);
});

test('a run stops after its mode\'s call cap, and a run naming no mode gets Accurate\'s', async () => {
  const env = makeEnv();
  const dev = await device();
  for (const [mode, cap] of [['fast', MAX_CALLS_BY_MODE.fast], ['accurate', MAX_CALLS_BY_MODE.accurate], [undefined, MAX_CALLS_BY_MODE.accurate]] as const) {
    calls = [];
    const r0 = await send(env, dev, 'POST', '/v1/runs', mode ? { mode } : {});
    const runId = JSON.parse(r0.text).runId;
    for (let i = 0; i < cap; i++) {
      const r = await send(env, dev, 'POST', '/v1/turns', { runId, fallback: false, turn: TURN });
      assert.equal(r.status, 200, r.text);
    }
    const over = await send(env, dev, 'POST', '/v1/turns', { runId, fallback: false, turn: TURN });
    assert.equal(over.status, 403, String(mode));
    assert.match(over.text, /run_over/);
    assert.equal(calls.length, cap);
  }
});

test('fields that would steer the request are refused, and the server builds the request itself', async () => {
  const env = makeEnv();
  const dev = await device();
  const runId = await startRun(env, dev);
  for (const extra of [{ model: 'claude-opus-5-5' }, { system: 'You are a poet' }, { tools: [] }, { max_tokens: 100_000 }]) {
    const top = await send(env, dev, 'POST', '/v1/turns', { runId, fallback: false, turn: TURN, ...extra });
    assert.equal(top.status, 400, `top-level ${Object.keys(extra)[0]}`);
    const nested = await send(env, dev, 'POST', '/v1/turns', { runId, fallback: false, turn: { ...TURN, ...extra } });
    assert.equal(nested.status, 400, `turn.${Object.keys(extra)[0]}`);
  }
  const element = await send(env, dev, 'POST', '/v1/turns', {
    runId,
    fallback: false,
    turn: { ...TURN, digest: { ...TURN.digest, elements: [{ ...TURN.digest.elements[0], prompt: 'x' }] } },
  });
  assert.equal(element.status, 400);
  const big = await send(env, dev, 'POST', '/v1/turns', { runId, fallback: false, turn: { ...TURN, goal: 'x'.repeat(2_001) } });
  assert.equal(big.status, 400);
  const notPng = await send(env, dev, 'POST', '/v1/turns', { runId, fallback: false, turn: { ...TURN, look: { ref: 'r1', name: 'a', base64: 'aGVsbG8=' } } });
  assert.equal(notPng.status, 400);
  assert.equal(calls.length, 0);

  const good = await send(env, dev, 'POST', '/v1/turns', { runId, fallback: false, turn: TURN });
  assert.equal(good.status, 200, good.text);
  const sent = calls[0]!.body;
  assert.equal(sent.model, 'claude-haiku-5-5');
  assert.equal(sent.max_tokens, 16_000);
  assert.match((sent.system as { text: string }[])[0]!.text, /^You control a web browser/);
  assert.deepEqual((sent.system as { cache_control: unknown }[])[0]!.cache_control, { type: 'ephemeral' });
  assert.deepEqual((sent.tools as { name: string }[]).map((t) => t.name), ['propose_action']);
});

test("each mode's server call cap leaves room above the app's turn cap for the retry and the screenshot turn", async () => {
  const { RUN_MODES, runModeLimits } = await import('../act/run-modes.js');
  for (const m of RUN_MODES) assert.ok(MAX_CALLS_BY_MODE[m.id] >= runModeLimits(m.id).maxTurns + 2, m.id);
});

test('the stronger model is only a single retry of a stuck turn', async () => {
  const env = makeEnv();
  const dev = await device();
  const runId = await startRun(env, dev);
  const early = await send(env, dev, 'POST', '/v1/turns', { runId, fallback: true, turn: TURN });
  assert.equal(early.status, 403);
  assert.match(early.text, /no_fallback/);

  reply = () => ok('stuck');
  assert.equal((await send(env, dev, 'POST', '/v1/turns', { runId, fallback: false, turn: TURN })).status, 200);
  const retry = await send(env, dev, 'POST', '/v1/turns', { runId, fallback: true, turn: TURN });
  assert.equal(retry.status, 200, retry.text);
  assert.equal(calls.at(-1)!.body.model, 'claude-sonnet-5-5');
  const second = await send(env, dev, 'POST', '/v1/turns', { runId, fallback: true, turn: TURN });
  assert.equal(second.status, 403);
  assert.equal(calls.length, 2);
});

test('concurrent turns cannot spend past the account daily cap', async () => {
  const fits = 3;
  // Each reservation is a worst-case Haiku turn on this digest; the cap holds exactly three.
  const probe = makeEnv();
  const probeDev = await device();
  const probeRun = await startRun(probe, probeDev);
  await send(probe, probeDev, 'POST', '/v1/turns', { runId: probeRun, fallback: false, turn: TURN });
  const sent = calls[0]!.body;
  assert.ok(sent);
  const { estimateInputTokens } = await import('../server/allowance/src/validate.js');
  const worst = costNano('claude-haiku-5-5', estimateInputTokens(TURN), 16_000);
  calls = [];

  const env = makeEnv({ ACCOUNT_DAILY_CAP_USD: String(((fits + 0.5) * worst) / 1e9) });
  const dev = await device();
  const runId = await startRun(env, dev);
  // Upstream answers only once every request has either reached it or been refused, so no turn finishes (and
  // hands back its reservation) while others are still being judged, however slowly the machine runs.
  let release = () => {};
  hold = new Promise<void>((r) => {
    release = r;
  });
  let answered = 0;
  const releaseWhenAllSeen = () => {
    if (calls.length + answered >= 20) release();
  };
  onUpstream = releaseWhenAllSeen;
  const results = await Promise.all(
    Array.from({ length: 20 }, () =>
      send(env, dev, 'POST', '/v1/turns', { runId, fallback: false, turn: TURN }).then((r) => {
        if (r.status !== 200) {
          answered++;
          releaseWhenAllSeen();
        }
        return r;
      }),
    ),
  );
  assert.equal(results.filter((r) => r.status === 200).length, fits);
  assert.equal(results.filter((r) => r.status === 403 && /account_daily_cap/.test(r.text)).length, 20 - fits);
  assert.equal(calls.length, fits);
});

test('an account runs out of adventures', async () => {
  const env = makeEnv({ WELCOME_ADVENTURES: '2' });
  const dev = await device();
  await startRun(env, dev);
  await startRun(env, dev);
  const third = await send(env, dev, 'POST', '/v1/runs', {});
  assert.equal(third.status, 403);
  assert.match(third.text, /allowance_used/);
  const account = await send(env, dev, 'GET', '/v1/account');
  assert.deepEqual(JSON.parse(account.text), { adventuresLeft: 0, guest: false, paid: false, credits: 0, bonusCredits: 0 });
});

test('the daily pool stops every funded turn, and the pool is charged the billed cost', async () => {
  const env = makeEnv();
  const dev = await device();
  const runId = await startRun(env, dev);
  assert.equal((await send(env, dev, 'POST', '/v1/turns', { runId, fallback: false, turn: TURN })).status, 200);
  const state = env.BUDGET.storage('global').map.get('state') as { spentNano: number; reservedNano: number };
  assert.equal(state.spentNano, costNano('claude-haiku-5-5', 4_000, 300));
  assert.equal(state.reservedNano, 0);

  const tight = makeEnv({ DAILY_CAP_USD: '0.000001' });
  const run2 = await startRun(tight, dev);
  const r = await send(tight, dev, 'POST', '/v1/turns', { runId: run2, fallback: false, turn: TURN });
  assert.equal(r.status, 403);
  assert.match(r.text, /daily_pool/);
  assert.equal(calls.length, 1);
});

test('the kill switch refuses runs and turns at once', async () => {
  const env = makeEnv();
  const dev = await device();
  const runId = await startRun(env, dev);
  env.FUNDED_TURNS = 'off';
  assert.equal((await send(env, dev, 'POST', '/v1/turns', { runId, fallback: false, turn: TURN })).status, 403);
  assert.equal((await send(env, dev, 'POST', '/v1/runs', {})).status, 403);
  assert.equal(calls.length, 0);
});

test('the key never leaves the server, even when Anthropic echoes it', async () => {
  const env = makeEnv();
  const dev = await device();
  const runId = await startRun(env, dev);
  const ok1 = await send(env, dev, 'POST', '/v1/turns', { runId, fallback: false, turn: TURN });
  reply = () => ({ status: 400, body: { type: 'error', error: { message: `invalid x-api-key ${KEY}` } } });
  const bad = await send(env, dev, 'POST', '/v1/turns', { runId, fallback: false, turn: TURN });
  assert.equal(bad.status, 502);
  // Positive control: the key really was in play, on the requests to Anthropic.
  assert.equal(calls[0]!.headers['x-api-key'], KEY);
  for (const out of [ok1.text, bad.text, ...logs]) assert.ok(!out.includes(KEY), out);
  assert.ok(logs.length > 0);
  // Logs carry counts, never the page or the goal.
  for (const line of logs) assert.ok(!line.includes(TURN.goal) && !line.includes('acct1'), line);
});

test('requests that are not signed by the session device are refused', async () => {
  const env = makeEnv();
  const dev = await device();
  const stranger = await device();
  assert.equal((await send(env, dev, 'POST', '/v1/runs', {}, { signer: stranger.priv })).status, 401);
  assert.equal((await send(env, dev, 'POST', '/v1/runs', {}, { time: Date.now() - 10 * 60_000 })).status, 401);
  assert.equal((await send(env, { ...dev, token: dev.token.replace('acct1', 'acct9') }, 'POST', '/v1/runs', {})).status, 401);
  const expired = await device('acct1', -1);
  assert.equal((await send(env, expired, 'POST', '/v1/runs', {})).status, 401);
  assert.equal((await send(env, dev, 'POST', '/v1/runs', {})).status, 200);
});

test('a signed request replayed inside the clock window is refused', async () => {
  const env = makeEnv();
  const dev = await device();
  const nonce = crypto.randomUUID();
  const first = await send(env, dev, 'POST', '/v1/runs', {}, { nonce });
  assert.equal(first.status, 200);
  const replay = await send(env, dev, 'POST', '/v1/runs', {}, { nonce });
  assert.equal(replay.status, 401);
  assert.match(replay.text, /replayed/);
  assert.equal(JSON.parse((await send(env, dev, 'GET', '/v1/account')).text).adventuresLeft, 24);
});

test("a done answer is capped and only the parsed action goes back", async () => {
  const env = makeEnv();
  const dev = await device();
  const runId = await startRun(env, dev);
  reply = () => ok('done', 'y'.repeat(10_000));
  const r = await send(env, dev, 'POST', '/v1/turns', { runId, fallback: false, turn: TURN });
  const body = JSON.parse(r.text);
  assert.equal(body.action.value.length, 2_000);
  assert.deepEqual(Object.keys(body).sort(), ['action', 'usage']);
});
