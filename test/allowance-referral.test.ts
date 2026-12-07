/**
 * Invites: each signed-in account has a code; a new account that enters one and finishes its first adventures gives
 * both sides free adventures. Off until REFERRAL_RUNS is set, held to new accounts, one code per friend, and capped a year.
 */

import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { createAllowanceClient } from '../main/electron/allowance-client.js';
import { redeemCode } from '../main/electron/allowance-codes.js';
import { referralMessage, referralOf } from '../main/electron/allowance-referral.js';
import worker from '../server/allowance/src/worker.js';
import { mintSession } from '../server/allowance/src/auth.js';
import type { Env } from '../server/allowance/src/env.js';
import { REFERRAL_RUNS_MAX, REFERRAL_YEAR_CAP, type ReferralState, referralRuns, rewardReferrer } from '../server/allowance/src/referrals.js';
import { makeEnv, SECRET } from './allowance-fakes.js';
import { inviteMessage } from '../renderer/InviteSection.js';

const DAY = 86_400_000;
const DIGEST = { url: 'https://example.com/', title: 'Example', excerpt: 'A page.', elements: [{ ref: 'r1', role: 'button', name: 'Go', visible: true, enabled: true }] };
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

let answer = 'done';
function anthropic(): void {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ type: 'message', content: [{ type: 'tool_use', input: { type: answer, ref: 'r1', value: 'ok' } }], usage: { input_tokens: 1_000, output_tokens: 50 } }), {
      status: 200,
    })) as typeof fetch;
}

async function person(env: Env, account: string) {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const pub = publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('base64url');
  const opts = { baseUrl: 'https://allowance.test', sessionToken: await mintSession(SECRET, account, pub, 3600), deviceKey: privateKey };
  const fetchImpl = ((u: RequestInfo | URL, init?: RequestInit) => worker.fetch(new Request(String(u), init), env)) as typeof fetch;
  const client = createAllowanceClient({ ...opts, fetchImpl });
  const redeem = (code: string) => redeemCode({ ...opts, fetchImpl }, code);
  let n = 0;
  const finish = async () => {
    n += 1;
    await client.fundedTurn({ goal: 'goal', digest: DIGEST, history: [] }, { runId: `${account}-${n}`, fallback: false, timeoutMs: 5_000 });
  };
  return { client, redeem, finish };
}

const storage = (env: Env, account: string) =>
  (env.ACCOUNTS as unknown as { storage(n: string): { get<T>(k: string): Promise<T | undefined>; put(k: string, v: unknown): Promise<void> } }).storage(account);
const ledger = async (env: Env, account: string) => (await storage(env, account).get<ReferralState>('state'))!;

test('invites are off until REFERRAL_RUNS is set: no code is shown and a code is not taken as one', async () => {
  anthropic();
  const env = makeEnv();
  const a = await person(env, 'off-a');
  assert.equal((await a.client.account()).referral, undefined);
  assert.equal((await ledger(env, 'off-a')).referralCode, undefined, 'no code is even made');
});

test('a new friend who enters a code and finishes 3 adventures gives each side the free adventures; the third adventure, not the code, pays', async () => {
  anthropic();
  const env = makeEnv({ REFERRAL_RUNS: '100' });
  const a = await person(env, 'inviter');
  const invite = (await a.client.account()).referral!;
  assert.match(invite.code, /^TB-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.deepEqual({ ...invite, code: '' }, { code: '', runs: 100, afterAdventures: 3, thisYear: 0, yearCap: REFERRAL_YEAR_CAP });
  assert.equal((await a.client.account()).referral!.code, invite.code, 'the code stays the same');

  await assert.rejects(a.redeem(invite.code), /your own invite code/);
  const b = await person(env, 'friend');
  await b.client.account();
  assert.match(await b.redeem(invite.code), /you and your friend each get 100 free adventures/);
  await assert.rejects(b.redeem(invite.code), /already used a friend/);

  answer = 'click';
  await b.finish();
  answer = 'done';
  await b.finish();
  await b.finish();
  const [friendBefore, inviterBefore] = [(await ledger(env, 'friend')).adventures!, (await ledger(env, 'inviter')).adventures!];
  assert.equal((await ledger(env, 'friend')).referralPaid, undefined, 'two finished adventures and an unfinished one earn nothing');

  await b.finish();
  const [fb, fa] = [await ledger(env, 'friend'), await ledger(env, 'inviter')];
  assert.equal(fb.adventures, friendBefore - 1 + 100, 'the friend spent one adventure and got 100');
  assert.equal(fa.adventures, inviterBefore + 100, 'the inviter got 100');
  for (const s of [fb, fa]) {
    assert.equal(s.haikuUntil, undefined, 'no Lite time');
    assert.equal(s.liteUntil, undefined, 'and ads stay on');
  }
  assert.equal((await a.client.account()).referral!.thisYear, 1);
  await b.finish();
  assert.equal((await ledger(env, 'friend')).adventures, fb.adventures! - 1, 'paid once');
  assert.equal((await ledger(env, 'inviter')).adventures, fa.adventures);
});

test('the reward is held to REFERRAL_RUNS_MAX however high the setting', () => {
  assert.equal(referralRuns('100'), 100);
  assert.equal(referralRuns('100000'), REFERRAL_RUNS_MAX);
  assert.equal(referralRuns('-5'), 0);
  assert.equal(referralRuns(undefined), 0);
});

test('a code is taken only by an account in its first two weeks; older accounts are told so', async () => {
  anthropic();
  const env = makeEnv({ REFERRAL_RUNS: '100' });
  const a = await person(env, 'inviter2');
  const { code } = (await a.client.account()).referral!;
  const old = await person(env, 'oldtimer');
  await old.client.account();
  await storage(env, 'oldtimer').put('state', { ...(await ledger(env, 'oldtimer')), createdAt: Date.now() - 15 * DAY });
  await assert.rejects(old.redeem(code), /for new accounts/);
  await storage(env, 'oldtimer').put('state', { ...(await ledger(env, 'oldtimer')), createdAt: undefined });
  await assert.rejects(old.redeem(code), /for new accounts/, 'a ledger from before invites is never new');
});

test('an inviter is rewarded once per friend and at most REFERRAL_YEAR_CAP times in any 365 days', () => {
  const now = Date.parse('2027-03-01T00:00:00Z');
  const s: ReferralState = {};
  for (let i = 0; i < REFERRAL_YEAR_CAP; i += 1) assert.equal(rewardReferrer(s, `f${i}`, 100, now), true);
  assert.equal(rewardReferrer(s, 'one-more', 100, now), false, 'the cap');
  assert.equal(s.adventures, REFERRAL_YEAR_CAP * 100);
  const later = now + 366 * DAY;
  assert.equal(rewardReferrer(s, 'f0', 100, later), true, 'a year on, the cap has room again');
  assert.equal(rewardReferrer(s, 'f0', 100, later), false, 'but never twice for one friend');
});

test('the app reads the invite and says what a code did', () => {
  const r = { code: 'TB-AAAA-BBBB', runs: 100, afterAdventures: 3, thisYear: 0, yearCap: 12 };
  assert.deepEqual(referralOf({ referral: r }), { referral: r });
  assert.deepEqual(referralOf({ referral: { ...r, runs: 0 } }), {}, 'invites off');
  assert.deepEqual(referralOf({}), {});
  assert.equal(referralMessage({ runs: 100, afterAdventures: 3 }), 'Invite code applied. Finish 3 adventures and you and your friend each get 100 free adventures.');
  assert.match(inviteMessage(r), /finish 3 adventures, you each get 100 free adventures\.$/);
  assert.match(inviteMessage({ ...r, thisYear: 12 }), /reward only your friend/);
});
