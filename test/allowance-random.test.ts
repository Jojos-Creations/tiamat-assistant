/** Invite codes and email sign-in codes draw every letter or digit equally often: a random value past the last whole multiple is drawn again. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeReferralCode } from '../server/allowance/src/referrals.js';
import { emailCode } from '../server/allowance/src/signin.js';

/** The platform's random source answering all ones first, the top of any range and the part a remainder skews, then zeros. */
function topThenZero(t: { mock: { method: (o: object, k: string, f: (a: ArrayBufferView) => ArrayBufferView) => unknown } }) {
  let calls = 0;
  t.mock.method(crypto, 'getRandomValues', (a: ArrayBufferView) => {
    new Uint8Array(a.buffer, a.byteOffset, a.byteLength).fill(calls++ === 0 ? 0xff : 0);
    return a;
  });
}

test('an invite code never uses a random value past the last multiple of its alphabet', (t) => {
  topThenZero(t);
  assert.equal(makeReferralCode(), 'TB-AAAA-AAAA');
});

test('an email code never uses a random value past the last multiple of a million', (t) => {
  topThenZero(t);
  assert.equal(emailCode(), '000000');
});

test('real codes keep their shape', () => {
  assert.match(makeReferralCode(), /^TB-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
  assert.match(emailCode(), /^\d{6}$/);
});
