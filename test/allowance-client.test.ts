/**
 * The app's allowance path: addons/assistant/act/claude.ts picks the person's own key over the allowance, and
 * addons/assistant/main/electron/allowance-client.ts talks to the real server code in-process (Node's crypto signing, the server's WebCrypto
 * verifying), with Anthropic mocked.
 */

import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { ClaudeActionError, proposeAction, setByokApiKey, setFundedTurn, type FundedTurn } from '../act/claude.js';
import type { ActionDigest } from '../act/types.js';
import { createAllowanceClient } from '../main/electron/allowance-client.js';
import worker from '../server/allowance/src/worker.js';
import { mintSession } from '../server/allowance/src/auth.js';
import { makeEnv, SECRET } from './allowance-fakes.js';

const DIGEST: ActionDigest = {
  url: 'https://example.com/',
  title: 'Example',
  excerpt: 'A page.',
  elements: [{ ref: 'r1', role: 'button', name: 'Go', visible: true, enabled: true }],
};

const realFetch = globalThis.fetch;
const savedKey = process.env.ANTHROPIC_API_KEY;

afterEach(() => {
  globalThis.fetch = realFetch;
  setByokApiKey(null);
  setFundedTurn(null);
  if (savedKey === undefined) delete process.env.ANTHROPIC_API_KEY;
  else process.env.ANTHROPIC_API_KEY = savedKey;
});

function anthropicReply(type: string) {
  return new Response(
    JSON.stringify({
      type: 'message',
      content: [{ type: 'tool_use', input: { type, ref: 'r1' } }],
      usage: { input_tokens: 1_000, output_tokens: 50 },
    }),
    { status: 200 },
  );
}

test("the person's own key goes straight to Anthropic, never to the allowance", async () => {
  delete process.env.ANTHROPIC_API_KEY;
  const urls: string[] = [];
  globalThis.fetch = (async (u: RequestInfo | URL) => {
    urls.push(String(u));
    return anthropicReply('click');
  }) as typeof fetch;
  let funded = 0;
  setFundedTurn(async () => {
    funded++;
    throw new Error('unused');
  });
  setByokApiKey('sk-ant-own');
  const action = await proposeAction('goal', DIGEST, [], { runId: 'run-1' });
  assert.equal(action.type, 'click');
  assert.equal(funded, 0);
  assert.deepEqual(urls, ['https://api.anthropic.com/v1/messages']);
});

test('without a key, a signed-in device uses the allowance; signed out, there is nothing to act with', async () => {
  delete process.env.ANTHROPIC_API_KEY;
  globalThis.fetch = (async () => assert.fail('no direct Anthropic call without a key')) as typeof fetch;
  const seen: { runId: string; fallback: boolean }[] = [];
  const fake: FundedTurn = async (_turn, o) => {
    seen.push({ runId: o.runId, fallback: o.fallback });
    return { action: { type: 'click', ref: 'r1' }, stats: { ms: 1, inputTokens: 1, outputTokens: 1, raw: null } };
  };
  setFundedTurn(fake);
  await proposeAction('goal', DIGEST, [], { runId: 'run-1' });
  await proposeAction('goal', DIGEST, [], { runId: 'run-1', model: 'claude-sonnet-5-5' });
  assert.deepEqual(seen, [
    { runId: 'run-1', fallback: false },
    { runId: 'run-1', fallback: true },
  ]);

  setFundedTurn(null);
  await assert.rejects(() => proposeAction('goal', DIGEST, [], { runId: 'run-1' }), /ANTHROPIC_API_KEY/);
});

test('the client signs requests the server accepts, opens one server run per adventure, and reports refusals', async () => {
  const env = makeEnv({ WELCOME_ADVENTURES: '1' });
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const pub = publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('base64url');
  const token = await mintSession(SECRET, 'acct1', pub, 3600);
  const anthropicCalls: string[] = [];
  globalThis.fetch = (async (u: RequestInfo | URL) => {
    anthropicCalls.push(String(u));
    return anthropicReply('click');
  }) as typeof fetch;
  const client = createAllowanceClient({
    baseUrl: 'https://allowance.test',
    sessionToken: token,
    deviceKey: privateKey,
    fetchImpl: ((u: RequestInfo | URL, init?: RequestInit) => worker.fetch(new Request(String(u), init), env)) as typeof fetch,
  });

  assert.equal(await client.adventuresLeft(), 1);
  const turn = { goal: 'goal', digest: DIGEST, history: [] };
  const first = await client.fundedTurn(turn, { runId: 'local-run-a', fallback: false, timeoutMs: 5_000 });
  assert.equal(first.action.type, 'click');
  assert.equal(first.stats.inputTokens, 1_000);
  await client.fundedTurn(turn, { runId: 'local-run-a', fallback: false, timeoutMs: 5_000 });
  assert.equal(await client.adventuresLeft(), 0, 'two turns of one adventure debit it once');
  assert.equal(anthropicCalls.length, 2);

  await assert.rejects(
    () => client.fundedTurn(turn, { runId: 'local-run-b', fallback: false, timeoutMs: 5_000 }),
    (err: unknown) => err instanceof ClaudeActionError && err.status === 403 && /used up/.test(err.message),
  );

  const stranger = generateKeyPairSync('ed25519').privateKey;
  const forged = createAllowanceClient({ baseUrl: 'https://allowance.test', sessionToken: token, deviceKey: stranger, fetchImpl: (u, i) => worker.fetch(new Request(String(u), i), env) });
  await assert.rejects(
    () => forged.fundedTurn(turn, { runId: 'local-run-c', fallback: false, timeoutMs: 5_000 }),
    (err: unknown) => err instanceof ClaudeActionError && err.status === 401,
  );
});

test('the client sends the person\'s choice with a new run and tells the app when the account has bought tokens', async () => {
  const env = makeEnv({ WELCOME_ADVENTURES: '3' });
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const pub = publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('base64url');
  const token = await mintSession(SECRET, 'acct-choice', pub, 3600);
  const models: string[] = [];
  globalThis.fetch = (async (_u: RequestInfo | URL, init?: RequestInit) => {
    models.push(JSON.parse(String(init?.body)).model);
    return anthropicReply('click');
  }) as typeof fetch;
  const paidSeen: boolean[] = [];
  const client = createAllowanceClient({
    baseUrl: 'https://allowance.test',
    sessionToken: token,
    deviceKey: privateKey,
    fetchImpl: ((u: RequestInfo | URL, init?: RequestInit) => worker.fetch(new Request(String(u), init), env)) as typeof fetch,
    onPaid: (p) => paidSeen.push(p),
  });
  const turn = { goal: 'goal', digest: DIGEST, history: [] };
  const choice = { model: 'claude-sonnet-5-5', effort: 'medium' as const };

  assert.deepEqual(await client.account(), { adventuresLeft: 3, paid: false, alpha: false, credits: 0, bonusCredits: 0 });
  await client.fundedTurn(turn, { runId: 'free-run', fallback: false, timeoutMs: 5_000, choice });
  assert.deepEqual(models, ['claude-haiku-5-5'], 'free: the server keeps Haiku');

  const stub = env.ACCOUNTS.get(env.ACCOUNTS.idFromName('acct-choice'));
  await stub.fetch(new Request('https://do/', { method: 'POST', body: JSON.stringify({ op: 'credit', nano: 1e9 }) }));
  await client.fundedTurn(turn, { runId: 'paid-run', fallback: false, timeoutMs: 5_000, choice });
  assert.deepEqual(models, ['claude-haiku-5-5', 'claude-sonnet-5-5'], 'bought tokens: the server runs the choice');
  assert.deepEqual(paidSeen, [false, false, true]);
  // $1 of model cost at 3x is 300 credits, less the Sonnet turn just run.
  assert.deepEqual(await client.account(), { adventuresLeft: 2, paid: true, alpha: false, credits: 299, bonusCredits: 0, dailyLimitCredits: 300, spentTodayCredits: 0 });
});
