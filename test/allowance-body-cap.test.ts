/** server/allowance: a body past the cap is refused as soon as it passes it, even when the sender names no length. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../server/allowance/src/worker.js';
import { makeEnv } from './allowance-fakes.js';

const CHUNK = 1_000_000;

function endless(pulled: { n: number; cancelled: boolean }): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      pulled.n += 1;
      if (pulled.n > 50) return controller.error(new Error('read past the cap'));
      controller.enqueue(new Uint8Array(CHUNK));
    },
    cancel() {
      pulled.cancelled = true;
    },
  });
}

for (const path of ['/v1/outcomes', '/v1/reports', '/v1/paddle', '/v1/admin/settings']) {
  test(`${path} stops reading a body with no length once it passes the cap`, async () => {
    const pulled = { n: 0, cancelled: false };
    const res = await worker.fetch(
      new Request(`https://allowance.test${path}`, { method: 'POST', body: endless(pulled), duplex: 'half' } as RequestInit),
      makeEnv(),
    );
    assert.equal(res.status, 413);
    assert.ok(pulled.n <= 7, `read ${pulled.n} chunks`);
    assert.equal(pulled.cancelled, true);
  });
}

test('a body under the cap is still read whole', async () => {
  const res = await worker.fetch(new Request('https://allowance.test/v1/outcomes', { method: 'POST', body: '{}' }), makeEnv());
  assert.notEqual(res.status, 413);
});
