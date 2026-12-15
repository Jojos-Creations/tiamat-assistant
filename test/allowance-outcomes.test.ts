/** server/allowance outcome totals and failure reports, and act/outcome.ts, which both ends validate with. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../server/allowance/src/worker.js';
import { b64url, sha256Hex, signingString } from '../server/allowance/src/auth.js';
import { MAX_DOMAINS_PER_DAY, MAX_ROWS_PER_DAY, OUTCOMES_PER_DEVICE_PER_DAY, OUTCOMES_PER_IP_PER_DAY, REPORT_TTL_MS, REPORTS_PER_DEVICE_PER_DAY, REPORTS_PER_IP_PER_DAY } from '../server/allowance/src/stats.js';
import { ipRegistry } from '../server/allowance/src/signin.js';
import type { Env } from '../server/allowance/src/env.js';
import { domainOf, issueOf, type Outcome, outcomeToSend, parseOutcome, parseReport, summarizeRun } from '../act/outcome.js';
import { makeEnv } from './allowance-fakes.js';

const STATS_TOKEN = 'stats-token-0123456789-0123456789-abcdef';

interface Dev {
  pub: string;
  priv: CryptoKey;
}

async function newDevice(): Promise<Dev> {
  const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  return { pub: b64url(await crypto.subtle.exportKey('raw', pair.publicKey)), priv: pair.privateKey };
}

async function signed(env: Env, dev: Dev, path: string, body: unknown, ip = '203.0.113.7') {
  const bytes = new TextEncoder().encode(JSON.stringify(body));
  const time = String(Date.now());
  const nonce = crypto.randomUUID();
  const sig = await crypto.subtle.sign({ name: 'Ed25519' }, dev.priv, new TextEncoder().encode(signingString('POST', path, time, nonce, await sha256Hex(bytes))));
  const res = await worker.fetch(
    new Request(`https://allowance.test${path}`, { method: 'POST', headers: { 'x-sb-time': time, 'x-sb-nonce': nonce, 'x-sb-signature': b64url(sig), 'cf-connecting-ip': ip }, body: bytes }),
    env,
  );
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

/** Writes to the device registry the way the guest-profile route does, so the key counts as one the server gave a profile. */
async function giveGuestProfile(env: Env, dev: Dev): Promise<void> {
  const ns = env.DEVICES;
  await ns.get(ns.idFromName(dev.pub)).fetch(new Request('https://do/', { method: 'POST', body: JSON.stringify({ op: 'guest', profileId: `guest-${dev.pub.slice(0, 8)}` }) }));
}

/** A device key the server already knows, as every app has once its first-launch guest profile exists. */
async function knownDevice(env: Env): Promise<Dev> {
  const dev = await newDevice();
  await giveGuestProfile(env, dev);
  return dev;
}

async function read(env: Env, path: string, token = STATS_TOKEN) {
  const res = await worker.fetch(new Request(`https://allowance.test${path}`, { headers: { authorization: `Bearer ${token}` } }), env);
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

const OUTCOME: Outcome = { v: 1, result: 'stuck', stuck: 'cap', steps: 10, mode: 'fast', fallback: true, lastAction: 'click', issue: 'missing_target', wall: 'none', funded: true, app: '0.1.0' };
const env0 = () => makeEnv({ STATS_TOKEN, FUNDED_TURNS: 'off' });
const day = () => new Date().toISOString().slice(0, 10);

test('an outcome is added to the day\'s totals, even with funded turns off, and stores nothing about the device', async () => {
  const env = env0();
  const dev = await knownDevice(env);
  assert.equal((await signed(env, dev, '/v1/outcomes', { deviceKey: dev.pub, outcome: OUTCOME })).status, 200);
  assert.equal((await signed(env, dev, '/v1/outcomes', { deviceKey: dev.pub, outcome: OUTCOME })).status, 200);
  assert.equal((await signed(env, dev, '/v1/outcomes', { deviceKey: dev.pub, outcome: { ...OUTCOME, result: 'done', stuck: 'none', domain: 'example.com' } })).status, 200);
  const r = await read(env, `/v1/stats/outcomes?day=${day()}`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.counts, {
    'stuck|cap|fast|fallback|click|missing_target|none|funded|0.1.0|6-10': 2,
    'done|none|fast|fallback|click|missing_target|none|funded|0.1.0|6-10': 1,
  });
  assert.deepEqual(r.json.domains, { 'example.com|done': 1 });
  const stored = JSON.stringify([...(env.STATS as unknown as { storage(n: string): { map: Map<string, unknown> } }).storage(`outcomes:${day()}`).map.values()]);
  assert.ok(!stored.includes(dev.pub), 'the totals never hold the device key');
});

test('an outcome with any field the server does not count is refused', async () => {
  const env = env0();
  const dev = await newDevice();
  for (const bad of [{ ...OUTCOME, goal: 'buy shoes' }, { ...OUTCOME, domain: 'https://example.com/a?b' }, { ...OUTCOME, steps: 61 }, { ...OUTCOME, wall: 'paywall' }]) {
    assert.equal((await signed(env, dev, '/v1/outcomes', { deviceKey: dev.pub, outcome: bad })).status, 400, JSON.stringify(bad));
  }
  const other = await newDevice();
  assert.equal((await signed(env, other, '/v1/outcomes', { deviceKey: dev.pub, outcome: OUTCOME })).status, 401, 'signed by another key');
});

test('one device sends only so many outcomes and reports a day', async () => {
  const env = env0();
  const dev = await knownDevice(env);
  const devices = env.DEVICES as unknown as { storage(n: string): { map: Map<string, { quotaDay?: string; quotas?: Record<string, number> }> } };
  await signed(env, dev, '/v1/outcomes', { deviceKey: dev.pub, outcome: OUTCOME });
  const state = devices.storage(dev.pub).map.get('state')!;
  devices.storage(dev.pub).map.set('state', { ...state, quotas: { outcome: OUTCOMES_PER_DEVICE_PER_DAY - 1, report: REPORTS_PER_DEVICE_PER_DAY } });
  assert.equal((await signed(env, dev, '/v1/outcomes', { deviceKey: dev.pub, outcome: OUTCOME })).status, 200);
  assert.equal((await signed(env, dev, '/v1/outcomes', { deviceKey: dev.pub, outcome: OUTCOME })).status, 429);
  assert.equal((await signed(env, dev, '/v1/reports', { deviceKey: dev.pub, report: REPORT })).status, 429);
});

test('a device key the server never gave a guest profile or a sign-in is refused, and nothing is kept for it', async () => {
  const env = env0();
  const devices = env.DEVICES as unknown as { storage(n: string): { map: Map<string, unknown> } };
  const stranger = await newDevice();
  const refused = await signed(env, stranger, '/v1/outcomes', { deviceKey: stranger.pub, outcome: OUTCOME });
  assert.deepEqual([refused.status, refused.json.error], [403, 'unknown_device']);
  assert.equal((await signed(env, stranger, '/v1/reports', { deviceKey: stranger.pub, report: REPORT })).status, 403);
  assert.equal(devices.storage(stranger.pub).map.size, 0, 'no nonce or quota was written for a made-up key');
  assert.deepEqual((await read(env, `/v1/stats/outcomes?day=${day()}`)).json.counts, {}, 'nothing was counted');
  assert.deepEqual((await read(env, '/v1/stats/reports')).json.reports, [], 'nothing was kept');

  await giveGuestProfile(env, stranger);
  assert.equal((await signed(env, stranger, '/v1/outcomes', { deviceKey: stranger.pub, outcome: OUTCOME })).status, 200, 'positive control: the same key once it has a guest profile');
  const signedIn = await newDevice();
  const ns = env.DEVICES;
  const now = Date.now();
  await ns.get(ns.idFromName(signedIn.pub)).fetch(new Request('https://do/', { method: 'POST', body: JSON.stringify({ op: 'signIn', accountId: 'acct-1', nonce: 'n-1', forgetAt: now + 60_000, now }) }));
  assert.equal((await signed(env, signedIn, '/v1/outcomes', { deviceKey: signedIn.pub, outcome: OUTCOME })).status, 200, 'a key an account signed in on is known too');
});

test('the guest profile the app makes at first launch is what lets its device key send outcomes', async () => {
  const env = makeEnv({ STATS_TOKEN, GUEST_ADVENTURES: '3', GUEST_DAILY_CAP_USD: '1' });
  const dev = await newDevice();
  assert.equal((await signed(env, dev, '/v1/outcomes', { deviceKey: dev.pub, outcome: OUTCOME })).status, 403);
  assert.equal((await signed(env, dev, '/v1/profile', { deviceKey: dev.pub })).status, 200);
  assert.equal((await signed(env, dev, '/v1/outcomes', { deviceKey: dev.pub, outcome: OUTCOME })).status, 200);
});

test('one internet address sends only so many outcomes and reports a day, whatever the device keys', async () => {
  const env = env0();
  const ip = '198.51.100.20';
  const devices = env.DEVICES as unknown as { storage(n: string): { map: Map<string, unknown> } };
  const registry = await ipRegistry(env, new Request('https://allowance.test/', { headers: { 'cf-connecting-ip': ip } }));
  devices.storage(registry).map.set('state', { accounts: [], nonces: {}, quotaDay: day(), quotas: { outcome: OUTCOMES_PER_IP_PER_DAY - 1, report: REPORTS_PER_IP_PER_DAY } });
  const first = await knownDevice(env);
  assert.equal((await signed(env, first, '/v1/outcomes', { deviceKey: first.pub, outcome: OUTCOME }, ip)).status, 200, 'positive control: the last outcome the address has left');
  const second = await knownDevice(env);
  const over = await signed(env, second, '/v1/outcomes', { deviceKey: second.pub, outcome: OUTCOME }, ip);
  assert.deepEqual([over.status, over.json.error], [429, 'too_many_from_ip'], 'a new key from the same address adds nothing');
  assert.equal((await signed(env, second, '/v1/reports', { deviceKey: second.pub, report: REPORT }, ip)).status, 429);
  assert.equal((await signed(env, second, '/v1/outcomes', { deviceKey: second.pub, outcome: OUTCOME }, '198.51.100.21')).status, 200, 'another address has its own count');
  const counts = (await read(env, `/v1/stats/outcomes?day=${day()}`)).json.counts as Record<string, number>;
  assert.equal(Object.values(counts).reduce((a, b) => a + b, 0), 2, 'only the two admitted outcomes were counted');
});

test('outcome rows stop being told apart past the day\'s limit', async () => {
  const env = env0();
  const stats = env.STATS as unknown as { storage(n: string): { map: Map<string, { counts: Record<string, number>; domains: object }> } };
  const counts = Object.fromEntries(Array.from({ length: MAX_ROWS_PER_DAY }, (_, i) => [`row${i}`, 1]));
  stats.storage(`outcomes:${day()}`).map.set('state', { counts, domains: {} });
  const dev = await knownDevice(env);
  await signed(env, dev, '/v1/outcomes', { deviceKey: dev.pub, outcome: { ...OUTCOME, app: '9.9.9-made-up' } });
  await signed(env, dev, '/v1/outcomes', { deviceKey: dev.pub, outcome: { ...OUTCOME, app: '9.9.8-made-up' } });
  const r = (await read(env, '/v1/stats/outcomes')).json.counts as Record<string, number>;
  assert.equal(r['(other)'], 2);
  assert.equal(Object.keys(r).length, MAX_ROWS_PER_DAY + 1);
});

test('site names stop being told apart past the day\'s limit', async () => {
  const env = env0();
  const stats = env.STATS as unknown as { storage(n: string): { map: Map<string, { counts: object; domains: Record<string, number> }> } };
  const domains = Object.fromEntries(Array.from({ length: MAX_DOMAINS_PER_DAY }, (_, i) => [`site${i}.com|done`, 1]));
  stats.storage(`outcomes:${day()}`).map.set('state', { counts: {}, domains });
  const dev = await knownDevice(env);
  await signed(env, dev, '/v1/outcomes', { deviceKey: dev.pub, outcome: { ...OUTCOME, domain: 'new.example' } });
  await signed(env, dev, '/v1/outcomes', { deviceKey: dev.pub, outcome: { ...OUTCOME, domain: 'site1.com', result: 'done', stuck: 'none' } });
  const r = (await read(env, '/v1/stats/outcomes')).json.domains as Record<string, number>;
  assert.equal(r['(other)|stuck'], 1);
  assert.equal(r['new.example|stuck'], undefined);
  assert.equal(r['site1.com|done'], 2, 'a site already counted today keeps its own row');
});

const REPORT = {
  v: 1,
  goal: 'find the opening hours',
  startUrl: 'https://www.example.com/',
  result: 'stuck',
  mode: 'fast',
  app: '0.1.0',
  steps: [{ turn: 1, url: 'https://www.example.com/', title: 'Example', action: { type: 'click', ref: 'r4' }, reason: 'stale ref: r4 not in current digest' }],
  screenshots: [{ turn: 1, jpeg: 'data:image/jpeg;base64,AAAA' }],
  note: 'it clicked the wrong menu',
};

test('a failure report is kept without the device key, read back with the stats token, and dropped after 30 days', async () => {
  const env = env0();
  const dev = await knownDevice(env);
  const sent = await signed(env, dev, '/v1/reports', { deviceKey: dev.pub, report: REPORT });
  assert.equal(sent.status, 200);
  const id = String(sent.json.id);
  const list = await read(env, '/v1/stats/reports');
  assert.deepEqual((list.json.reports as Array<Record<string, unknown>>).map((e) => [e.id, e.result, e.domain]), [[id, 'stuck', 'example.com']]);
  const one = await read(env, `/v1/stats/reports/${id}`);
  assert.equal(one.json.goal, REPORT.goal);
  assert.equal(one.json.note, REPORT.note);
  assert.ok(!JSON.stringify(one.json).includes(dev.pub), 'the report never holds the device key');

  assert.equal((await read(env, '/v1/stats/reports', 'wrong-token-0123456789-0123456789-abc')).status, 401);
  assert.equal((await read(makeEnv({ FUNDED_TURNS: 'off' }), '/v1/stats/reports', '')).status, 401, 'no token set: nothing reads them');
  assert.equal((await read(makeEnv({ STATS_TOKEN: 'short' }), '/v1/stats/reports', 'short')).status, 401, 'a guessable token reads nothing');

  const store = (env.REPORTS as unknown as { storage(n: string): { map: Map<string, unknown> } }).storage('reports').map;
  const old = store.get(`report:${id}`) as { at: number };
  store.set(`report:${id}`, { ...old, at: old.at - REPORT_TTL_MS - 1 });
  store.set('index', [{ ...((store.get('index') as object[])[0] as object), at: old.at - REPORT_TTL_MS - 1 }]);
  assert.equal((await read(env, `/v1/stats/reports/${id}`)).status, 404, 'an old report is not served');
  assert.deepEqual((await read(env, '/v1/stats/reports')).json.reports, []);
  assert.equal(store.has(`report:${id}`), false, 'and is deleted');
});

test('a report outside its limits is refused', async () => {
  const env = env0();
  const dev = await newDevice();
  const bad = [
    { ...REPORT, cookies: 'x' },
    { ...REPORT, goal: 'x'.repeat(1_001) },
    { ...REPORT, screenshots: [{ turn: 1, jpeg: 'data:image/png;base64,AAAA' }] },
    { ...REPORT, steps: [{ ...REPORT.steps[0], html: '<p>' }] },
  ];
  for (const report of bad) assert.equal((await signed(env, dev, '/v1/reports', { deviceKey: dev.pub, report })).status, 400);
});

test('summarizeRun reads the outcome from the turns, ignoring the person\'s own actions', () => {
  const s = summarizeRun({
    result: 'stuck',
    mode: 'accurate',
    wall: 'login',
    turns: [
      { action: { type: 'click' }, model: 'claude-haiku-5-5' },
      { action: { type: 'click', actor: 'human' } },
      { action: { type: 'fill' }, rejected: true, reason: 'ref r9 is disabled', model: 'claude-sonnet-5-5', stuckReason: 'cap' },
    ],
  });
  assert.deepEqual(s, { v: 1, result: 'stuck', stuck: 'cap', steps: 2, mode: 'accurate', fallback: true, lastAction: 'fill', issue: 'disabled_target', wall: 'login' });
  assert.equal(summarizeRun({ result: 'done', mode: 'fast', wall: 'none', turns: [{ action: { type: 'done' }, stuckReason: 'cap' }] }).stuck, 'none');
  assert.equal(issueOf({ rejected: true, reason: 'stale ref: r1 not in current digest' }), 'missing_target');
  assert.equal(issueOf({ rejected: true, reason: 'repeated identical action — loop guard' }), 'loop');
  assert.equal(issueOf({ error: 'Allowance server error (500)' }), 'error');
  assert.equal(domainOf('https://www.Shop.Example.co.uk:8443/cart?id=7'), 'shop.example.co.uk');
  assert.equal(domainOf('file:///Users/joe/a.html'), undefined);
  assert.equal(domainOf('http://127.0.0.1/'), undefined, 'an address, not a site name');
  assert.ok(parseOutcome({ ...s, funded: false, app: '0.1.0' }), 'what summarizeRun makes is what the server counts');
  assert.ok(parseReport(REPORT));
});

test("the app names the site only with the person's switch on, and drops anything the server would not count", () => {
  const summary = summarizeRun({ result: 'done', mode: 'fast', wall: 'none', turns: [{ action: { type: 'done' } }] });
  const off = outcomeToSend(summary, 'https://www.example.com/orders/123', { shareDomain: false, funded: true, app: '0.1.0' });
  assert.equal(off?.domain, undefined);
  assert.equal(JSON.stringify(off).includes('example'), false);
  const on = outcomeToSend(summary, 'https://www.example.com/orders/123', { shareDomain: true, funded: false, app: '0.1.0' });
  assert.equal(on?.domain, 'example.com');
  assert.equal(on?.funded, false);
  assert.equal(outcomeToSend({ ...summary, goal: 'x' }, 'https://example.com', { shareDomain: false, funded: true, app: '0.1.0' }), null);
});
