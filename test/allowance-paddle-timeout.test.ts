/** Every network call that something waits on carries a time limit, so a stalled connection fails instead of hanging. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startCheckout } from '../server/allowance/src/paddle.js';
import { makeEnv } from './allowance-fakes.js';

test('the allowance server\'s Paddle calls have a time limit', async (t) => {
  let seen: RequestInit | undefined;
  t.mock.method(globalThis, 'fetch', async (_url: string, init?: RequestInit) => {
    seen = init;
    return Response.json({ data: { checkout: { url: 'https://pay.test/c' } } });
  });
  const env = makeEnv({ PADDLE_CATALOG: JSON.stringify({ pack: { price: 'pri_pack', credits: 1000 } }), PADDLE_API_KEY: 'k', CHECKOUT_URL: 'https://allowance.test/checkout' });
  const res = await startCheckout(env, 'acct', { item: 'pack' }, false);
  assert.equal(res.status, 200, await res.clone().text());
  assert.ok(seen?.signal instanceof AbortSignal, 'Paddle carries a signal');
  assert.equal(seen.signal.aborted, false, 'Paddle\'s signal is not already spent');
});
