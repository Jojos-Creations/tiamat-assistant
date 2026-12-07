/**
 * Stress-test fixes, set C: the Assistant's prompt says it cannot time actions and takes facts only from pages; a stuck
 * stop on a bot check or sign-in page is labelled as that wall; a model call's undici timeout is called a timeout; a
 * failed fallback model is logged, not swallowed; the bench's simulated model answers a fallback request at once.
 */
import './hostFixture.js';
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildMessagesBody } from '../act/prompt.js';
import { stuckWallKind } from '../act/stuck-wall.js';
import { fetchFailureMessage } from '../act/fetch-failure.js';
import { ClaudeActionError, proposeAction, setByokApiKey } from '../act/claude.js';
import { startRun } from '../main/electron/act-service.js';
import type { RunDeps, RunProgress } from '../main/electron/act-run-types.js';
import type { ActionDigest, AgentAction } from '../act/types.js';

afterEach(() => setByokApiKey(null));

const digest = (over: Partial<ActionDigest> = {}): ActionDigest => ({
  url: 'https://shop.example/item',
  title: 'Item',
  excerpt: 'A thing for sale.',
  elements: [{ ref: 'e1', role: 'button', name: 'Add to cart', visible: true, enabled: true }],
  ...over,
});

const systemOf = (): string => (buildMessagesBody('claude-haiku-5-5', { goal: 'g', digest: digest(), history: [] }) as { system: { text: string }[] }).system.map((b) => b.text).join('\n');

test('the system prompt says the Assistant cannot time actions and must report what was reached versus asked', () => {
  const system = systemOf();
  assert.match(system, /You cannot time actions; each turn takes seconds\. If the goal asks to act at a moment or value, do your best, then say in done what was actually reached versus asked\./);
  assert.ok(!/timed stop|stop_at|wait_until/i.test(system), 'and no timed-stop action was added');
});

test('the system prompt says a fact comes from a page of the run, never from memory, and an unshown name is flagged', () => {
  const system = systemOf();
  assert.match(system, /A fact comes from a page of this run, never from memory/);
  assert.match(system, /Latin family name/);
  assert.match(system, /say in done that the page did not show it/);
  assert.match(system, /a remembered fact may be given only if it is clearly flagged as from memory, not checked on the page/, 'and the rule agrees with the done rule that allows a flagged remembered answer');
});

test('stuckWallKind: a bot-check page, a sign-in page and the sites that stopped runs are labelled; ordinary pages are not', () => {
  const field = (name: string, secret = false) => ({ ref: 'e2', role: 'textbox', name, visible: true, enabled: true, ...(secret ? { secret: true } : {}) });
  // Walls
  assert.equal(stuckWallKind(digest({ title: 'Robot or human?', excerpt: 'Activate and hold the button to confirm that you are human.' })), 'challenge');
  assert.equal(stuckWallKind(digest({ title: 'Bot or not?', excerpt: 'Confirm you are not a bot.' })), 'challenge');
  assert.equal(stuckWallKind(digest({ title: 'Just a moment...', excerpt: '' })), 'challenge');
  assert.equal(stuckWallKind(digest({ title: 'Quora', excerpt: 'Log in to continue', elements: [field('Email'), field('Password', true), { ref: 'e3', role: 'button', name: 'Login', visible: true, enabled: true }] })), 'login');
  assert.equal(stuckWallKind(digest({ title: 'Sign in', excerpt: 'Welcome back', elements: [field('Email'), field('Password', true)] })), 'login');
  // Negative controls
  assert.equal(stuckWallKind(digest()), null, 'an ordinary product page');
  assert.equal(stuckWallKind(digest({ excerpt: 'Our checkout is protected. ' + 'Long article text. '.repeat(80) + ' captcha', elements: [{ ref: 'e1', role: 'link', name: 'Sign in', visible: true, enabled: true }] })), null, 'a long page that mentions a captcha, with a Sign in link in its nav, is not a wall');
  assert.equal(stuckWallKind(digest({ elements: [{ ref: 'e1', role: 'link', name: 'Sign in', visible: true, enabled: true }] })), null, 'a thin page with only a Sign in link and no password field is not a login wall');
});

function runStuck(page: ActionDigest, more: Partial<RunDeps> = {}) {
  const progress: RunProgress[] = [];
  const deps: RunDeps = {
    openTarget: () => ({ webContents: {} as unknown as import('electron').WebContents, shared: false }),
    navigate: async () => {},
    buildDigest: async () => page,
    proposeAction: async () => ({ type: 'stuck' }) satisfies AgentAction,
    executeAction: async () => {},
    destroy: () => {},
    ...more,
  };
  return { progress, result: startRun('find the price', page.url, (p) => void progress.push(p), deps) };
}

test('a run the model gives up on, on a bot-check page, ends labelled as a challenge; on a sign-in page as a login; on a plain page unlabelled', async () => {
  const check = runStuck(digest({ title: 'Robot or human?', excerpt: 'Confirm that you are human.' }));
  assert.equal(await check.result, 'stuck');
  const last = check.progress.at(-1)!;
  assert.equal(last.stuckReason, 'model');
  assert.equal(last.wallKind, 'challenge');

  const login = runStuck(digest({ title: 'Log in', excerpt: 'Log in to continue', elements: [{ ref: 'e2', role: 'textbox', name: 'Password', visible: true, enabled: true, secret: true }] }));
  assert.equal(await login.result, 'stuck');
  assert.equal(login.progress.at(-1)!.wallKind, 'login');

  const plain = runStuck(digest());
  assert.equal(await plain.result, 'stuck');
  assert.equal(plain.progress.at(-1)!.stuckReason, 'model');
  assert.equal(plain.progress.at(-1)!.wallKind, undefined, 'negative control: an ordinary page is not labelled');
});

test('the label changes nothing about what the run does: no action reaches the wall page and no wall event is emitted', async () => {
  const executed: AgentAction[] = [];
  const walls: unknown[] = [];
  const r = runStuck(digest({ title: 'Just a moment...', excerpt: '' }), { executeAction: async (_t, a) => { executed.push(a); }, emitWall: (e) => void walls.push(e) });
  assert.equal(await r.result, 'stuck');
  assert.deepEqual(executed, []);
  assert.deepEqual(walls, []);
});

test('fetchFailureMessage calls undici\'s header timeout a timeout, and leaves other failures as they were', () => {
  const headers = Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('Headers Timeout Error'), { code: 'UND_ERR_HEADERS_TIMEOUT' }) });
  assert.match(fetchFailureMessage(headers, false, 15_000), /timed out.*UND_ERR_HEADERS_TIMEOUT/);
  assert.equal(fetchFailureMessage(new TypeError('fetch failed'), false, 15_000), 'fetch failed', 'negative control: a plain fetch failure keeps its message');
  assert.equal(fetchFailureMessage(new Error('x'), true, 15_000), 'Claude call timed out after 15000ms', 'our own abort is unchanged');
  assert.equal(fetchFailureMessage('weird', false, 1), 'weird');
});

test('a fallback model that fails is logged, and the first model\'s stuck answer stands', async () => {
  const warned: string[] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => void warned.push(args.map(String).join(' '));
  try {
    const r = runStuck(digest(), {
      activeModel: () => 'claude-haiku-5-5',
      fallbackModel: (m) => (m === 'claude-haiku-5-5' ? 'claude-sonnet-5-5' : null),
      proposeAction: async (_g, _d, _h, opts) => {
        if (opts?.model === 'claude-sonnet-5-5') throw new Error('Claude call timed out: the model did not answer in time (UND_ERR_HEADERS_TIMEOUT)');
        return { type: 'stuck' } satisfies AgentAction;
      },
    });
    assert.equal(await r.result, 'stuck');
  } finally {
    console.warn = original;
  }
  assert.equal(warned.filter((w) => /fallback model failed/.test(w) && /UND_ERR_HEADERS_TIMEOUT/.test(w)).length, 1, warned.join('\n'));
});

test('the bench: the simulated model answers a fallback request at once, refuses one after the run is over, and records the screenshots it was shown', async () => {
  const { startSimServer, finishRun, simStats } = await import('../tools/act-bench/sim.mjs');
  const server = await startSimServer({ port: 0 });
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(5_000) });
  try {
    // The run's first turn: an agent answers it through /_answer. The system prompt is the array form the app sends.
    const png = Buffer.from('not really a png').toString('base64');
    const first = post('/r1/v1/messages', { model: 'claude-haiku-5-5', system: [{ type: 'text', text: 'SYS' }], tools: [], messages: [{ role: 'user', content: [{ type: 'text', text: 'goal' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: png } }] }] });
    const turn = (await (await fetch(`${base}/_next/r1`)).json()) as { system: string; user: string };
    assert.equal(turn.system, 'SYS', 'the array form of the system prompt is flattened to its text');
    await post('/_answer/r1', { type: 'stuck', value: 'no' });
    assert.equal(((await (await first).json()) as { content: { input: { type: string } }[] }).content[0]!.input.type, 'stuck');
    // The fallback request: another model, same run. Nothing is waiting to answer it, so it must come back at once (the 5 s abort is the failure).
    const t0 = Date.now();
    const fb = await post('/r1/v1/messages', { model: 'claude-sonnet-5-5', system: 'SYS', tools: [], messages: [{ role: 'user', content: 'goal' }] });
    assert.equal(fb.status, 200);
    assert.ok(Date.now() - t0 < 2_000);
    assert.equal(((await fb.json()) as { content: { input: { type: string } }[] }).content[0]!.input.type, 'stuck');
    // Once the run is over, a late request is refused.
    finishRun('r1', 'stuck');
    assert.equal((await post('/r1/v1/messages', { model: 'claude-sonnet-5-5', system: 'SYS', tools: [], messages: [{ role: 'user', content: 'goal' }] })).status, 503);
    assert.equal(simStats('r1').shots.length, 0, 'no screenshots dir was given, so none is recorded');
  } finally {
    server.close();
  }
});

test('the bench: a turn timeout defaults below 300 s, and sim.mjs records the screenshot paths for the judge', () => {
  const run = readFileSync(new URL('../tools/act-bench/run.mjs', import.meta.url), 'utf8');
  const m = /ACT_TURN_TIMEOUT_MS: '(\d+)'/.exec(run);
  assert.ok(m, 'run.mjs sets a turn timeout');
  assert.ok(Number(m![1]) < 300_000, `turn timeout ${m![1]} ms is under undici's 300 s`);
  const sim = readFileSync(new URL('../tools/act-bench/sim.mjs', import.meta.url), 'utf8');
  assert.match(sim, /s\.shots\.push\(file\)/);
  assert.match(sim, /shots: s\.shots/);
});

/** Runs proposeAction against a fetch that rejects with `failure`, and returns the error it threw. */
async function proposeFailing(failure: Error): Promise<Error> {
  setByokApiKey('test-key');
  const original = globalThis.fetch;
  globalThis.fetch = (async () => { throw failure; }) as typeof fetch;
  try {
    await proposeAction('goal', digest(), []);
  } catch (err) {
    return err as Error;
  } finally {
    globalThis.fetch = original;
  }
  throw new Error('proposeAction did not throw: this proved nothing');
}

test('proposeAction: undici\'s header timeout, surfaced by fetch as "fetch failed", is reported as a timeout; a plain fetch failure keeps its message', async () => {
  const timeout = Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('Headers Timeout Error'), { code: 'UND_ERR_HEADERS_TIMEOUT' }) });
  const err = await proposeFailing(timeout);
  assert.ok(err instanceof ClaudeActionError);
  assert.match(err.message, /timed out/);
  assert.match(err.message, /UND_ERR_HEADERS_TIMEOUT/);
  const plain = await proposeFailing(new TypeError('fetch failed'));
  assert.ok(plain instanceof ClaudeActionError);
  assert.equal(plain.message, 'fetch failed', 'negative control: no timeout code, no timeout wording');
});
