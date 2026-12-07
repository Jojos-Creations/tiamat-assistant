/**
 * "Finish with Sonnet": with no automatic stronger retry on free runs, a stuck run can be finished on Sonnet from
 * credits. The server runs a rescue on Sonnet from credits and refuses it without them rather than run it free; the
 * app carries the rescue from the button to the server.
 */

import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { proposeAction, setByokApiKey, setFundedTurn, type FundedTurn } from '../act/claude.js';
import type { ActionDigest } from '../act/types.js';
import { createAllowanceClient } from '../main/electron/allowance-client.js';
import worker from '../server/allowance/src/worker.js';
import { mintSession } from '../server/allowance/src/auth.js';
import { freeModels } from '../server/allowance/src/prices.js';
import { makeEnv, SECRET } from './allowance-fakes.js';
import { finishOffer } from '../renderer/FinishWithSonnet.js';
import type { ActRun } from '../renderer/actRuns.js';

const DIGEST: ActionDigest = { url: 'https://example.com/', title: 'Example', excerpt: 'A page.', elements: [{ ref: 'r1', role: 'button', name: 'Go', visible: true, enabled: true }] };
const realFetch = globalThis.fetch;
const savedKey = process.env.ANTHROPIC_API_KEY;
afterEach(() => {
  globalThis.fetch = realFetch;
  setByokApiKey(null);
  setFundedTurn(null);
  if (savedKey === undefined) delete process.env.ANTHROPIC_API_KEY;
  else process.env.ANTHROPIC_API_KEY = savedKey;
});

let answer = 'click';
const reply = () => new Response(JSON.stringify({ type: 'message', content: [{ type: 'tool_use', input: { type: answer, ref: 'r1' } }], usage: { input_tokens: 1_000, output_tokens: 50 } }), { status: 200 });

async function clientFor(account: string, over: Record<string, string> = {}) {
  const env = makeEnv({ WELCOME_ADVENTURES: '3', ...over });
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const pub = publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('base64url');
  const client = createAllowanceClient({
    baseUrl: 'https://allowance.test',
    sessionToken: await mintSession(SECRET, account, pub, 3600),
    deviceKey: privateKey,
    fetchImpl: ((u: RequestInfo | URL, init?: RequestInit) => worker.fetch(new Request(String(u), init), env)) as typeof fetch,
  });
  const credit = (nano: number) => env.ACCOUNTS.get(env.ACCOUNTS.idFromName(account)).fetch(new Request('https://do/', { method: 'POST', body: JSON.stringify({ op: 'credit', nano }) }));
  return { env, client, credit };
}

test('the free model has no stronger retry when FREE_FALLBACK_MODEL is none, as wrangler.toml now ships', () => {
  assert.deepEqual(freeModels('claude-haiku-5-5', 'none'), { model: 'claude-haiku-5-5' });
  assert.deepEqual(freeModels('claude-haiku-5-5', 'claude-sonnet-5-5'), { model: 'claude-haiku-5-5', fallback: 'claude-sonnet-5-5' });
});

test('a rescue runs on Sonnet from credits and uses no adventure; without credits it is refused, never run free', async () => {
  const models: string[] = [];
  globalThis.fetch = (async (_u: RequestInfo | URL, init?: RequestInit) => {
    models.push(JSON.parse(String(init?.body)).model);
    return reply();
  }) as typeof fetch;
  const { client, credit } = await clientFor('acct-rescue');
  const turn = { goal: 'goal', digest: DIGEST, history: [] };

  await assert.rejects(client.fundedTurn(turn, { runId: 'broke', fallback: false, timeoutMs: 5_000, rescue: true }), /credits are used up/);
  assert.deepEqual(models, [], 'no model call without credits');
  assert.equal((await client.account()).adventuresLeft, 3, 'a refused rescue spends no adventure');

  await credit(1e9);
  answer = 'stuck';
  await client.fundedTurn(turn, { runId: 'rescued', fallback: false, timeoutMs: 5_000, rescue: true, choice: { model: 'claude-opus-5-5', effort: 'high' } });
  assert.deepEqual(models, ['claude-sonnet-5-5'], 'Sonnet, whatever else was chosen');
  const after = await client.account();
  assert.equal(after.adventuresLeft, 3);
  assert.ok(after.credits < 300, 'paid from credits');

  await assert.rejects(client.fundedTurn(turn, { runId: 'rescued', fallback: true, timeoutMs: 5_000, rescue: true }), /no stronger retry/);
  assert.deepEqual(models, ['claude-sonnet-5-5'], 'a stuck rescue never retries on Opus');
});

test('proposeAction sends the rescue with no Settings choice', async () => {
  delete process.env.ANTHROPIC_API_KEY;
  const seen: Parameters<FundedTurn>[1][] = [];
  setFundedTurn(async (_t, o) => {
    seen.push(o);
    return { action: { type: 'click', ref: 'r1' }, stats: { ms: 1, inputTokens: 0, outputTokens: 0, raw: null } } as never;
  });
  await proposeAction('goal', DIGEST, [], { runId: 'r', rescue: true });
  await proposeAction('goal', DIGEST, [], { runId: 'r2' });
  assert.deepEqual([seen[0]?.rescue, seen[0]?.choice, seen[1]?.rescue], [true, undefined, undefined]);
});

test('the offer shows under the newest stuck run of a signed-in account with no key, and asks for credits when there are none', () => {
  const run = { phase: 'stuck', goal: 'g', panelId: 'p' } as ActRun;
  const status = (credits: number) => ({ configured: true, signedIn: true, adventuresLeft: 1, providers: [], credits }) as never;
  assert.equal(finishOffer(run, true, status(50), false)?.canFinish, true);
  assert.equal(finishOffer(run, true, status(0), false)?.canFinish, false);
  assert.equal(finishOffer(run, false, status(50), false), null, 'an older run');
  assert.equal(finishOffer(run, true, status(50), true), null, 'an own key');
  assert.equal(finishOffer({ ...run, rescue: true }, true, status(50), false), null, 'a rescue that got stuck');
  assert.equal(finishOffer({ ...run, phase: 'done' }, true, status(50), false), null);
  assert.equal(finishOffer(run, true, { ...(status(50) as object), signedIn: false } as never, false), null);
});
