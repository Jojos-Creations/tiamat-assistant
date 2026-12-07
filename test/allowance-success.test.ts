/** The public success rate: server/allowance's GET /v1/stats/success and the app's reading of it in addons/assistant/main/electron/allowance-success.ts. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../server/allowance/src/worker.js';
import { SUCCESS_DAYS, SUCCESS_MIN_ADVENTURES, successRate } from '../server/allowance/src/stats.js';
import type { Env } from '../server/allowance/src/env.js';
import { adventureSuccessRate, parseSuccessRate } from '../main/electron/allowance-success.js';
import { successRateMessage } from '../renderer/AdventureSuccessRate.js';
import { makeEnv } from './allowance-fakes.js';

const DAY_MS = 86_400_000;
const dayOf = (t: number) => new Date(t).toISOString().slice(0, 10);

/** Adds `n` outcomes with `result` to the totals of the day `daysAgo` before now, as POST /v1/outcomes would. */
async function add(env: Env, daysAgo: number, result: 'done' | 'stuck' | 'stopped', n: number) {
  const stub = env.STATS.get(env.STATS.idFromName(`outcomes:${dayOf(Date.now() - daysAgo * DAY_MS)}`));
  for (let i = 0; i < n; i++) {
    await stub.fetch(new Request('https://do/', { method: 'POST', body: JSON.stringify({ op: 'add', key: `${result}|x|fast|-|click|none|none|funded|0.2.0|3-5` }) }));
  }
}

const get = async (env: Env) => {
  const res = await worker.fetch(new Request('https://allowance.test/v1/stats/success'), env);
  return { status: res.status, cache: res.headers.get('cache-control'), json: (await res.json()) as Record<string, unknown> };
};

test('the rate counts done against done plus stuck over the last week, leaving out stopped runs and older days', async () => {
  const env = makeEnv();
  await add(env, 0, 'done', 20);
  await add(env, SUCCESS_DAYS - 1, 'done', 10);
  await add(env, 2, 'stuck', 10);
  await add(env, 1, 'stopped', 50);
  await add(env, SUCCESS_DAYS, 'stuck', 100);
  assert.deepEqual(await successRate(env, Date.now()), { days: SUCCESS_DAYS, adventures: 40, done: 30, rate: 0.75 });
});

test('the rate is public, cached for a few minutes, works with funded turns off, and is null below the minimum', async () => {
  const env = makeEnv({ FUNDED_TURNS: 'off' });
  await add(env, 0, 'done', SUCCESS_MIN_ADVENTURES - 1);
  const few = await get(env);
  assert.equal(few.status, 200, 'no sign-in and no stats token needed');
  assert.equal(few.cache, 'public, max-age=300');
  assert.deepEqual(few.json, { days: SUCCESS_DAYS, rate: null }, 'below the minimum not even the counts are sent');

  const fresh = makeEnv();
  await add(fresh, 0, 'done', SUCCESS_MIN_ADVENTURES);
  assert.equal((await get(fresh)).json.rate, 1);
  await add(fresh, 0, 'stuck', SUCCESS_MIN_ADVENTURES);
  assert.equal((await get(fresh)).json.rate, 1, 'served from the cache, so one burst of requests reads the totals once');
});

test('only the totals leave the server', async () => {
  const env = makeEnv();
  await add(env, 0, 'done', SUCCESS_MIN_ADVENTURES);
  assert.deepEqual(Object.keys((await get(env)).json).sort(), ['adventures', 'days', 'done', 'rate']);
});

test('the app reads the rate from the real server code, and gives null with no server or when it is down', async () => {
  const env = makeEnv();
  await add(env, 0, 'done', SUCCESS_MIN_ADVENTURES);
  const viaWorker = ((u: RequestInfo | URL, init?: RequestInit) => worker.fetch(new Request(String(u), init), env)) as typeof fetch;
  assert.deepEqual(await adventureSuccessRate('https://allowance.test', viaWorker), { rate: 1, adventures: SUCCESS_MIN_ADVENTURES, days: SUCCESS_DAYS });
  assert.equal(await adventureSuccessRate(undefined, viaWorker), null);
  assert.equal(await adventureSuccessRate('https://allowance.test', (async () => { throw new Error('offline'); }) as typeof fetch), null);
});

test('the app shows a rate only when the server sends a real one', () => {
  assert.deepEqual(parseSuccessRate({ days: 7, adventures: 40, done: 30, rate: 0.75 }), { rate: 0.75, adventures: 40, days: 7 });
  for (const bad of [{ days: 7, adventures: 10, done: 10, rate: null }, { days: 7, adventures: 40, rate: 1.5 }, { days: 7, adventures: 0, rate: 0.5 }, { rate: 0.5 }, null, 'x']) {
    assert.equal(parseSuccessRate(bad), null, JSON.stringify(bad));
  }
  assert.equal(
    successRateMessage({ rate: 0.776, adventures: 1240, days: 7 }),
    "Adventures finished what they were asked 78% of the time this week (1,240 adventures). Each adventure's anonymous outcome helps raise it.",
  );
});
