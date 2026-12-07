/**
 * Alpha friend invites: a tester's own invite code lets friends into the alpha, within limits the tester never sees.
 */

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../server/allowance/src/worker.js';
import { b64url, mintSession, sha256Hex, signingString } from '../server/allowance/src/auth.js';
import type { Env } from '../server/allowance/src/env.js';
import { alphaSummary } from '../server/allowance/src/feed.js';
import { makeEnv, SECRET } from './allowance-fakes.js';
import { alphaModelsOf } from '../main/electron/allowance-codes.js';
import { ALPHA_INVITE_REFUSALS } from '../main/electron/allowance-alpha-invite.js';
import { redeemCode } from '../main/electron/allowance-codes.js';
import { generateKeyPairSync } from 'node:crypto';

const ALPHA = { ALPHA_INVITE_CODES: 'tester-one, tester-two', ALPHA_ENDS: '2999-01-01' };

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

/** A tester in the alpha by a listed code, and the invite code its account answer carries. */
async function tester(env: Env, id: string, alphaCode: string): Promise<{ dev: Device; code: string }> {
  const dev = await device(id);
  assert.equal((await send(env, dev, 'POST', '/v1/alpha', { code: alphaCode })).status, 200);
  const account = await send(env, dev, 'GET', '/v1/account');
  const invite = account.json.alphaInvite as { code?: unknown } | undefined;
  assert.equal(typeof invite?.code, 'string', JSON.stringify(account.json));
  return { dev, code: invite?.code as string };
}

async function inAlpha(env: Env, dev: Device): Promise<boolean> {
  return (await send(env, dev, 'GET', '/v1/account')).json.alpha === true;
}

const realLog = console.log;
beforeEach(() => {
  console.log = () => {};
});
afterEach(() => {
  console.log = realLog;
});

test('a tester gets an invite code, and a friend who enters it joins the alpha', async () => {
  const env = makeEnv(ALPHA);
  const { code } = await tester(env, 'tester-a', 'tester-one');
  const friend = await device('friend-a');
  assert.equal(await inAlpha(env, friend), false);
  const joined = await send(env, friend, 'POST', '/v1/codes', { code });
  assert.equal(joined.status, 200, JSON.stringify(joined.json));
  assert.equal(joined.json.alpha, true);
  assert.equal(await inAlpha(env, friend), true);
  // The friend is a tester now, with a code of its own that lets its friends in too.
  const second = await send(env, friend, 'GET', '/v1/account');
  const friendCode = (second.json.alphaInvite as { code: string }).code;
  assert.notEqual(friendCode, code);
  const next = await device('friend-of-friend');
  assert.equal((await send(env, next, 'POST', '/v1/codes', { code: friendCode })).json.alpha, true);
  const summary = await alphaSummary(env, Date.now());
  assert.equal(summary.alpha.friendsAdmitted, 2);
  assert.equal(summary.alpha.mostFriendsByOne, 1);
});

test('the account answer carries the code and the end day only, never a limit', async () => {
  const env = makeEnv({ ...ALPHA, ALPHA_FRIENDS_PER_DAY: '7', ALPHA_FRIENDS_PER_TESTER: '43', ALPHA_FRIENDS_TOTAL: '911' });
  const dev = await device('tester-b');
  await send(env, dev, 'POST', '/v1/alpha', { code: 'tester-one' });
  const invite = (await send(env, dev, 'GET', '/v1/account')).json.alphaInvite as Record<string, unknown>;
  assert.deepEqual(Object.keys(invite).sort(), ['alphaEnds', 'code']);
  assert.equal(invite.alphaEnds, '2999-01-01');
  const text = JSON.stringify(await send(env, dev, 'GET', '/v1/account'));
  for (const limit of ['"7"', ':7,', '43', '911']) assert.equal(text.includes(limit), false, limit);
});

test('the daily limit rests a code until the next day, with an answer that names no number', async () => {
  const env = makeEnv({ ...ALPHA, ALPHA_FRIENDS_PER_DAY: '2' });
  const { code } = await tester(env, 'tester-c', 'tester-one');
  const first = await device('friend-c1');
  for (const id of ['friend-c1', 'friend-c2']) assert.equal((await send(env, await device(id), 'POST', '/v1/codes', { code })).status, 200);
  const third = await send(env, await device('friend-c3'), 'POST', '/v1/codes', { code });
  assert.equal(third.status, 429);
  assert.deepEqual(third.json, { error: 'invite_resting' });
  // A friend already in asks again and is still let in, so a retry does not use up a place or meet the limit.
  assert.equal((await send(env, first, 'POST', '/v1/codes', { code })).status, 200);
  assert.equal((await alphaSummary(env, Date.now())).alpha.friendsAdmitted, 2);
});

test('the per-tester and overall limits close a code, and a total of 0 turns friend invites off', async () => {
  const perTester = makeEnv({ ...ALPHA, ALPHA_FRIENDS_PER_TESTER: '1' });
  const { code } = await tester(perTester, 'tester-d', 'tester-one');
  assert.equal((await send(perTester, await device('friend-d1'), 'POST', '/v1/codes', { code })).status, 200);
  const closed = await send(perTester, await device('friend-d2'), 'POST', '/v1/codes', { code });
  assert.equal(closed.status, 403);
  assert.deepEqual(closed.json, { error: 'invite_closed' });

  const total = makeEnv({ ...ALPHA, ALPHA_FRIENDS_TOTAL: '1' });
  const one = await tester(total, 'tester-e', 'tester-one');
  const two = await tester(total, 'tester-f', 'tester-two');
  assert.equal((await send(total, await device('friend-e1'), 'POST', '/v1/codes', { code: one.code })).status, 200);
  assert.deepEqual((await send(total, await device('friend-f1'), 'POST', '/v1/codes', { code: two.code })).json, { error: 'invite_closed' });

  const off = makeEnv({ ...ALPHA, ALPHA_FRIENDS_TOTAL: '0' });
  const dev = await device('tester-g');
  await send(off, dev, 'POST', '/v1/alpha', { code: 'tester-one' });
  assert.equal((await send(off, dev, 'GET', '/v1/account')).json.alphaInvite, undefined);
});

test('a tester switched off, by account id or by the code itself, keeps the alpha but its code lets nobody in', async () => {
  for (const [n, off] of [['h', () => 'someone-else, tester-h'], ['n', (code: string) => `someone-else, ${code.toLowerCase()}`]] as const) {
    const env = makeEnv(ALPHA);
    const { dev, code } = await tester(env, `tester-${n}`, 'tester-one');
    env.ALPHA_FRIENDS_OFF = off(code);
    assert.equal((await send(env, dev, 'GET', '/v1/account')).json.alphaInvite, undefined, n);
    assert.equal(await inAlpha(env, dev), true);
    const friend = await device(`friend-${n}`);
    assert.equal((await send(env, friend, 'POST', '/v1/codes', { code })).status, 403);
    assert.equal(await inAlpha(env, friend), false);
  }
});

test('with referrals on, one entry of a tester\'s code joins the alpha and records the referral', async () => {
  const env = makeEnv({ ...ALPHA, REFERRAL_RUNS: '5', ALPHA_FRIENDS_PER_DAY: '1' });
  const { code } = await tester(env, 'tester-o', 'tester-one');
  const friend = await device('friend-o1');
  const first = await send(env, friend, 'POST', '/v1/codes', { code });
  assert.equal(first.json.alpha, true, JSON.stringify(first.json));
  assert.equal((first.json.referral as { runs: number }).runs, 5);
  assert.deepEqual((await send(env, friend, 'POST', '/v1/codes', { code })).json, { error: 'referral_used' });
  // Turned away by the day's limit, a second friend still gets the referral the card promised.
  const second = await send(env, await device('friend-o2'), 'POST', '/v1/codes', { code });
  assert.equal(second.status, 200);
  assert.equal(second.json.alpha, undefined);
  assert.equal((second.json.referral as { runs: number }).runs, 5);
});

test('with referrals on, a friend the referral refuses still hears the code\'s own refusal', async () => {
  const env = makeEnv({ ...ALPHA, REFERRAL_RUNS: '5', ALPHA_FRIENDS_PER_DAY: '1' });
  const { code } = await tester(env, 'tester-q', 'tester-one');
  assert.equal((await send(env, await device('friend-q1'), 'POST', '/v1/codes', { code })).status, 200);
  const older = await device('friend-q2');
  await send(env, older, 'GET', '/v1/account');
  const state = env.ACCOUNTS.storage('friend-q2').map.get('state') as { createdAt: number };
  state.createdAt = Date.now() - 30 * 86_400_000;
  assert.deepEqual((await send(env, older, 'POST', '/v1/codes', { code })).json, { error: 'invite_resting' });
});

test('the app says both what joining with a tester\'s code did and what the referral gives', async () => {
  const { privateKey } = generateKeyPairSync('ed25519');
  const fetchImpl = (async () => new Response(JSON.stringify({ alpha: true, alphaEnds: '2999-01-01', referral: { runs: 5, afterAdventures: 3 } }), { status: 200 })) as typeof fetch;
  const said = await redeemCode({ baseUrl: 'https://allowance.test', deviceKey: privateKey, sessionToken: 't', fetchImpl }, 'TB-AAAA-BBBB');
  assert.match(said, /^You're in the alpha\..*Invite code applied\. Finish 3 adventures and you and your friend each get 5 free adventures\.$/);
});

test('a code that rested for the day lets friends in again the next UTC day', async () => {
  const env = makeEnv(ALPHA);
  const limits = { perDay: 1, perTester: 50, total: 1000 };
  const friend = (accountId: string, day: string) =>
    env.INVITES.get(env.INVITES.idFromName('invites')).fetch(new Request('https://do/', { method: 'POST', body: JSON.stringify({ op: 'friend', inviterId: 'tester-p', accountId, day, limits }) })).then((r: Response) => r.json());
  assert.deepEqual(await friend('p1', '2026-11-20'), { ok: true });
  assert.deepEqual(await friend('p2', '2026-11-20'), { ok: false, reason: 'friends_today' });
  assert.deepEqual(await friend('p2', '2026-11-21'), { ok: true });
  assert.deepEqual(await friend('p3', '2026-11-21'), { ok: false, reason: 'friends_today' });
});

test('the app shows each refusal a tester\'s code can give in words, never a status code', async () => {
  const { privateKey } = generateKeyPairSync('ed25519');
  for (const [status, error] of [[429, 'invite_resting'], [403, 'invite_closed']] as const) {
    const fetchImpl = (async () => new Response(JSON.stringify({ error }), { status })) as typeof fetch;
    await assert.rejects(redeemCode({ baseUrl: 'https://allowance.test', deviceKey: privateKey, sessionToken: 't', fetchImpl }, 'TB-AAAA-BBBB'), { message: ALPHA_INVITE_REFUSALS[error] });
  }
});

test('a code from an account outside the alpha lets nobody into the alpha', async () => {
  const env = makeEnv({ ...ALPHA, REFERRAL_RUNS: '5' });
  const outsider = await device('outsider');
  const referral = (await send(env, outsider, 'GET', '/v1/account')).json;
  assert.equal(referral.alphaInvite, undefined);
  const code = (referral.referral as { code: string }).code;
  const friend = await device('friend-i');
  const used = await send(env, friend, 'POST', '/v1/codes', { code });
  assert.equal(used.json.alpha, undefined, JSON.stringify(used.json));
  assert.equal(await inAlpha(env, friend), false);
});

test('a tester entering its own code is told so, and a tester entering another\'s takes no place', async () => {
  const env = makeEnv(ALPHA);
  const a = await tester(env, 'tester-j', 'tester-one');
  const b = await tester(env, 'tester-k', 'tester-two');
  assert.deepEqual((await send(env, a.dev, 'POST', '/v1/codes', { code: a.code })).json, { error: 'own_code' });
  const other = await send(env, a.dev, 'POST', '/v1/codes', { code: b.code });
  assert.equal(other.status, 200);
  assert.equal(other.json.alpha, true);
  assert.equal((await alphaSummary(env, Date.now())).alpha.friendsAdmitted, 0);
});

test('a guest who enters a tester\'s code is sent to sign in', async () => {
  const env = makeEnv(ALPHA);
  const { code } = await tester(env, 'tester-l', 'tester-one');
  env.ACCOUNTS.storage('guest-l').map.set('state', { adventures: 3, welcomed: true, runs: {}, day: '', spentTodayNano: 0, reservedNano: 0, guest: true });
  const guest = await device('guest-l');
  assert.equal((await send(env, guest, 'POST', '/v1/codes', { code })).status, 402);
  assert.equal((await alphaSummary(env, Date.now())).alpha.friendsAdmitted, 0);
});

test('the app reads the invite from the account answer, and its words name no limit', async () => {
  const env = makeEnv(ALPHA);
  const dev = await device('tester-m');
  await send(env, dev, 'POST', '/v1/alpha', { code: 'tester-one' });
  const account = (await send(env, dev, 'GET', '/v1/account')).json;
  const { alphaInvite } = alphaModelsOf(account);
  assert.equal(alphaInvite?.code, (account.alphaInvite as { code: string }).code);
  assert.deepEqual(alphaModelsOf({}).alphaInvite, undefined);
  assert.deepEqual(alphaModelsOf({ alphaInvite: { code: '' } }).alphaInvite, undefined);

  const words = Object.values(ALPHA_INVITE_REFUSALS).join(' ');
  assert.equal(/\d/.test(words), false, words);
  assert.equal(/unlimited|limit/i.test(words), false, words);
});
