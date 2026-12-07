/**
 * The app's code field path, main/electron/allowance-codes.ts and the account() read, against the real allowance server
 * code in-process: every refusal the server gives becomes a sentence, and a good code shows up as alpha in the status.
 */

import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { promoMessage, redeemCode as joinAlpha } from '../main/electron/allowance-codes.js';
import { alphaNote } from '../renderer/CodeField.js';
import { createAllowanceClient } from '../main/electron/allowance-client.js';
import { registerAllowanceAlphaHandlers } from '../main/ipc/allowance-alpha-handlers.js';
import type { HostIpc } from '../host-types.js';
import worker from '../server/allowance/src/worker.js';
import { mintSession } from '../server/allowance/src/auth.js';
import { INVITE_TRIES_PER_DAY } from '../server/allowance/src/invites.js';
import { makeEnv, SECRET } from './allowance-fakes.js';

const realLog = console.log;
afterEach(() => {
  console.log = realLog;
});

async function signedIn(over: Parameters<typeof makeEnv>[0] | ReturnType<typeof makeEnv>, accountId = 'acct-alpha') {
  console.log = () => {};
  const env = 'ACCOUNTS' in over ? over : makeEnv(over);
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const pub = publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('base64url');
  const sessionToken = await mintSession(SECRET, accountId, pub, 3600);
  const fetchImpl = ((u: RequestInfo | URL, init?: RequestInit) => worker.fetch(new Request(String(u), init), env)) as typeof fetch;
  const opts = { baseUrl: 'https://allowance.test', sessionToken, deviceKey: privateKey, fetchImpl };
  return { opts, client: createAllowanceClient(opts) };
}

const ALPHA = { ALPHA_INVITE_CODES: 'tester-one, tester-two', ALPHA_ENDS: '2999-01-01', ALPHA_ACCOUNT_DAILY_CAP_USD: '5' };

test('a good invite code joins the alpha, trimmed, and account() then says alpha', async () => {
  const { opts, client } = await signedIn(ALPHA);
  assert.equal((await client.account()).alpha, false);
  await joinAlpha(opts, '  tester-one \n');
  assert.equal((await client.account()).alpha, true);
});

test('a wrong code and a used code read the same', async () => {
  const env = makeEnv(ALPHA);
  const first = await signedIn(env, 'acct-first');
  await joinAlpha(first.opts, 'tester-two');
  const second = await signedIn(env, 'acct-second');
  for (const code of ['not-a-code', 'tester-two']) {
    await assert.rejects(joinAlpha(second.opts, code), { message: "That code didn't work. Check it and try again." });
  }
  assert.equal((await second.client.account()).alpha, false);
});

test('too many tries in a day are refused with their own sentence', async () => {
  const { opts } = await signedIn(ALPHA);
  for (let i = 0; i < INVITE_TRIES_PER_DAY; i++) await assert.rejects(joinAlpha(opts, `wrong-${i}`), /didn't work/);
  await assert.rejects(joinAlpha(opts, 'tester-one'), { message: 'Too many codes were tried on this account today. Try again tomorrow.' });
});

test('with no alpha running, an invite is just a code that does not work', async () => {
  const { opts } = await signedIn({ ALPHA_INVITE_CODES: 'tester-one', ALPHA_ENDS: '' });
  await assert.rejects(joinAlpha(opts, 'tester-one'), { message: "That code didn't work. Check it and try again." });
  const ended = await signedIn({ ALPHA_INVITE_CODES: 'tester-one', ALPHA_ENDS: '2000-01-01' });
  await assert.rejects(joinAlpha(ended.opts, 'tester-one'), /didn't work/);
});

test('the IPC handler refuses an empty or oversized code before the main process uses it', async () => {
  const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
  const ipc = { handle: (ch: string, fn: (e: unknown, ...a: unknown[]) => unknown) => handlers.set(ch, fn) } as unknown as HostIpc;
  const seen: string[] = [];
  registerAllowanceAlphaHandlers(ipc, { joinAlpha: async (c: string) => (seen.push(c), 'ok') });
  const call = handlers.get('allowance:join-alpha')!;
  for (const bad of ['', '   ', 'x'.repeat(65), 42, null]) assert.throws(() => call({}, bad), /Enter the code/);
  assert.equal(await call({}, 'tester-one'), 'ok');
  assert.deepEqual(seen, ['tester-one']);
});

test('a promo code says what it gave, and the alpha line counts down to the model choice', async () => {
  const env = makeEnv({ ADMIN_TOKEN: 'admin-token-for-tests-0123456789', ALPHA_INVITE_CODES: 'tester-one', ALPHA_ENDS: '2999-01-01', ALPHA_STRONG_AFTER_RUNS: '3' });
  const make = (body: unknown) =>
    worker.fetch(new Request('https://allowance.test/v1/admin/promos', { method: 'POST', headers: { authorization: 'Bearer admin-token-for-tests-0123456789' }, body: JSON.stringify(body) }), env);
  await make({ code: 'GIFT-5', adventures: 5, dailyCapUsd: 1, capUntil: '2999-01-01', alphaModels: true, redeemBy: '2999-01-01', maxUses: 1 });
  const { opts, client } = await signedIn(env);
  assert.equal(await joinAlpha(opts, 'tester-one'), "You're in the alpha. Adventures don't use up your free count while it runs.");
  const before = await client.account();
  assert.deepEqual([before.strongModels, before.alphaRunsDone, before.strongAfterRuns], [undefined, 0, 3]);
  assert.equal(
    alphaNote({ configured: true, signedIn: true, adventuresLeft: 1, providers: [], ...before }),
    "You're in the alpha. Adventures don't use up your free count while it runs. Finish 3 more adventures to pick Sonnet or Opus.",
  );
  assert.equal(
    await joinAlpha(opts, 'GIFT-5'),
    'Code applied: 5 free adventures added; more use each day through Jan 1; you can pick Sonnet or Opus in Settings for your alpha adventures.',
  );
  const after = await client.account();
  assert.equal(after.strongModels, true);
  assert.match(alphaNote({ configured: true, signedIn: true, adventuresLeft: 1, providers: [], ...after })!, /You can pick Sonnet or Opus for them in Settings\.$/);
  assert.equal(promoMessage({}), 'Code applied.');
});
