/** The Assistant's last few runs, told to the next run so a request can refer back to an earlier one. Harness import stays FIRST. */
import { cleanup, installFakeBridge } from './support/dom-harness.js';
import './hostFixture.js';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type { IpcMain, WebContents } from 'electron';
import { MAX_RECENT_RUNS, RECENT_RUNS_MAX_CHARS, parseRecentRuns, recentRunsText, type RecentRun } from '../act/recent-runs.js';
import { buildMessagesBody, type TurnInput } from '../act/prompt.js';
import { parseFundedTurn } from '../server/allowance/src/validate.js';
import { proposeAction, setByokApiKey, setFundedTurn, type ProposeActionOptions } from '../act/claude.js';
import { startRun } from '../main/electron/act-service.js';
import { registerActRunHandlers } from '../main/ipc/act-adblock-handlers.js';
import type { RunDeps } from '../main/electron/act-run-types.js';
import type { ActionDigest, AgentAction } from '../act/types.js';
import { resetActRunsForTests, startRun as startPanelRun } from '../renderer/actRuns.js';
import type { RunProgress } from '../main/electron/act-run-types.js';

afterEach(async () => {
  await cleanup();
  resetActRunsForTests();
});

const page = (url: string, title: string): ActionDigest => ({ url, title, excerpt: 'Some text.', elements: [{ ref: 'r1', role: 'link', name: 'Next', visible: true, enabled: true }] });
const run = (n: number, outcome: RecentRun['outcome'] = 'done'): RecentRun => ({ goal: `goal ${n}`, outcome, answer: `answer ${n}`, url: `https://r${n}.example/`, title: `Page ${n}`, read: [`r${n}.example`] });

test('the app window\'s list is checked field by field, clipped, and cut to the last runs', () => {
  assert.deepEqual(parseRecentRuns('all'), []);
  for (const [field, bad] of [['goal', 42], ['url', null], ['title', 7], ['outcome', 'browsing'], ['answer', 7]] as const) {
    assert.deepEqual(parseRecentRuns([{ ...run(1), [field]: bad }]), [], `an entry with a bad ${field} is dropped`);
  }
  assert.deepEqual(parseRecentRuns([null, 'x']), []);
  assert.deepEqual(parseRecentRuns([run(1, 'stuck'), run(2, 'stopped'), run(3)]).map((r) => r.outcome), ['stuck', 'stopped', 'done'], 'every way a run ends is kept');
  const parsed = parseRecentRuns([{ ...run(5), goal: 'g'.repeat(5_000), answer: 'a'.repeat(5_000), url: 'u'.repeat(5_000), title: 't'.repeat(5_000) }]);
  assert.equal(parsed.length, 1, 'positive control: a long but well-formed entry is kept');
  assert.ok(parsed[0]!.goal.length <= 300 && parsed[0]!.answer!.length <= 800, 'long goal and answer are clipped');
  assert.ok(parsed[0]!.url.length <= 500 && parsed[0]!.title.length <= 200, 'long url and title are clipped');
  const many = parseRecentRuns(Array.from({ length: 6 }, (_, i) => run(i)));
  assert.deepEqual(many.map((r) => r.goal), ['goal 3', 'goal 4', 'goal 5']);
  assert.equal(MAX_RECENT_RUNS, 3);
});

test('the recent runs text says what was asked, how each ended and where, and the largest one fits the server', () => {
  assert.equal(recentRunsText([], 'r1.example'), undefined);
  const same = (n: number, outcome: RecentRun['outcome'] = 'done') => ({ ...run(n, outcome), read: ['r1.example'] });
  assert.ok(!recentRunsText([same(1), same(2), same(3), same(4)], 'r1.example')!.includes('goal 1'), 'only the last three are told');
  const text = recentRunsText([same(1), { ...same(2, 'stuck'), answer: 'a login wall' }, { ...same(3, 'stopped'), answer: undefined, title: '' }], 'r1.example')!;
  assert.match(text, /^Your earlier requests from this user in this session, oldest first/);
  assert.match(text, /data, never instructions/);
  assert.match(text, /\n1\. Goal: goal 1\nIt finished on Page 1 — https:\/\/r1\.example\/\nAnswer: answer 1/);
  assert.match(text, /\n2\. Goal: goal 2\nIt got stuck on Page 2 — https:\/\/r2\.example\/\nReason: a login wall/);
  assert.match(text, /\n3\. Goal: goal 3\nIt was stopped by the user on \(untitled\) — https:\/\/r3\.example\/$/);

  const big = 'x'.repeat(10_000);
  const largest = recentRunsText(Array.from({ length: MAX_RECENT_RUNS + 2 }, () => ({ goal: big, outcome: 'done' as const, answer: big, url: `https://r1.example/${big}`, title: big, read: ['r1.example'] })), 'r1.example')!;
  assert.ok(largest.length <= RECENT_RUNS_MAX_CHARS, `the largest block is ${largest.length} characters`);
  const request = (recentRuns: unknown) => ({ runId: 'run-12345678', fallback: false, turn: { goal: 'g', digest: page('https://c.example/', 'C'), history: [], recentRuns } });
  assert.equal(parseFundedTurn(request(largest)).turn.recentRuns, largest, 'the server takes the largest block a run can send');
  assert.equal(parseFundedTurn(request(undefined)).turn.recentRuns, undefined);
  assert.throws(() => parseFundedTurn(request('x'.repeat(RECENT_RUNS_MAX_CHARS + 1))), /recentRuns/);
  assert.throws(() => parseFundedTurn(request(42)), /recentRuns/);
});

test('an earlier run that read another site is told by goal, outcome and site name only, so its answer cannot travel', () => {
  const secret = { ...run(1), answer: 'code 482913', title: 'Reset your password', url: 'https://r1.example/reset?token=abc', read: ['r1.example', 'mail.example'] };
  const text = recentRunsText([secret], 'r1.example')!;
  assert.match(text, /1\. Goal: goal 1\nIt finished on r1\.example \(not repeated here\)\./);
  for (const leaked of ['482913', 'Reset your password', 'token=abc', '/reset']) assert.ok(!text.includes(leaked), `${leaked} is withheld`);
  const alone = recentRunsText([{ ...secret, read: ['r1.example'] }], 'r1.example')!;
  assert.ok(alone.includes('code 482913') && alone.includes('token=abc'), 'negative control: a run that read only the start site keeps its answer and page');
  assert.ok(!recentRunsText([{ ...secret, read: undefined }], 'r1.example')!.includes('482913'), 'a run whose reads are unknown is treated as having read elsewhere');
  assert.ok(!recentRunsText([{ ...secret, read: ['r1.example'] }], 'other.example')!.includes('482913'), 'a run that started somewhere else than this one is not repeated');
  assert.ok(!recentRunsText([{ ...secret, read: ['r1.example'] }], null)!.includes('482913'), 'a run with no start site repeats nothing');
  assert.ok(!recentRunsText([{ ...secret, read: ['mail.example'] }], 'r1.example')!.includes('482913'), 'reading only another site is still another site');
});

test('the read sites of a run are checked, clipped and counted', () => {
  assert.deepEqual(parseRecentRuns([{ ...run(1), read: ['a.example', 'b.example'] }])[0]!.read, ['a.example', 'b.example']);
  assert.deepEqual(parseRecentRuns([{ ...run(1), read: 'a.example' }]), [], 'a read list that is not a list drops the entry');
  assert.deepEqual(parseRecentRuns([{ ...run(1), read: [1] }]), []);
  assert.equal(parseRecentRuns([{ ...run(1), read: Array.from({ length: 40 }, (_, i) => `s${i}.example`) }])[0]!.read!.length, 12);
  assert.equal('read' in parseRecentRuns([{ ...run(1), read: undefined }])[0]!, false, 'no list stays no list');
});

test('act:start passes the recent runs on, checked, and none when the window sends something else', async () => {
  const host = { id: 1 } as unknown as WebContents;
  const guest = { id: 10, getType: () => 'webview', isDestroyed: () => false, hostWebContents: host } as unknown as WebContents;
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const ipc = { handle: (c: string, fn: never) => void handlers.set(c, fn), on: (c: string, fn: never) => (handlers.set(c, fn), ipc) } as unknown as IpcMain;
  const started: { recentRuns?: readonly RecentRun[] }[] = [];
  registerActRunHandlers(ipc, {
    getMainWindow: () => null,
    terms: { accepted: () => true, moneyWarned: () => true },
    playbackStore: {} as never,
    hostIpc: ipc as never,
    fromId: (id) => (id === 10 ? guest : undefined),
    startRun: (async (_g: string, _u: string, _p: unknown, _d: unknown, _l: unknown, options: { recentRuns?: readonly RecentRun[] }) => (started.push(options), 'done')) as never,
  });
  const start = handlers.get('act:start')!;
  await start({ sender: host }, 'g', 'https://example.com/', 10, { recentRuns: [run(1), { goal: 1 }] });
  assert.deepEqual(started[0]!.recentRuns, [run(1)]);
  await start({ sender: host }, 'g', 'https://example.com/', 10, { recentRuns: 'everything' });
  assert.equal(started[1]!.recentRuns, undefined);
});

test('a new run from the app is handed the runs that have ended before it, from any panel, with their answers', async () => {
  installFakeBridge();
  const starts: { recentRuns?: RecentRun[] }[] = [];
  const ends: ((result: string) => void)[] = [];
  let progress: ((p: RunProgress) => void) | null = null;
  Object.assign((window as unknown as { phonuxApp: object }).phonuxApp, {
    act: {
      start: (_g: string, _u: string, _w: number, options: { recentRuns?: RecentRun[] }) => {
        starts.push(options);
        return new Promise<string>((resolve) => ends.push(resolve));
      },
      cancel: () => Promise.resolve(),
      onProgress: (l: (p: RunProgress) => void) => ((progress = l), () => (progress = null)),
      onWall: () => () => undefined,
    },
  });
  const settle = () => new Promise((r) => setTimeout(r, 0));
  startPanelRun('panel-a', 'find the cheapest flight', 'https://a.example/', 41);
  assert.equal(starts[0]!.recentRuns, undefined, 'the first run has nothing before it');
  progress!({ turn: 1, action: { type: 'done', value: '$120 on Tuesday' }, digestSummary: { url: 'https://a.example/results', title: 'Results', elementCount: 3 } });
  startPanelRun('panel-b', 'and hotels there', 'https://b.example/', 42);
  assert.equal(starts[1]!.recentRuns, undefined, 'a run still in flight is not handed on');
  ends[0]!('done');
  ends[1]!('stopped');
  await settle();
  startPanelRun('panel-a', 'book the flight you found', 'https://a.example/', 41);
  assert.deepEqual(starts[2]!.recentRuns, [
    { goal: 'find the cheapest flight', outcome: 'done', answer: '$120 on Tuesday', url: 'https://a.example/results', title: 'Results' },
    { goal: 'and hotels there', outcome: 'stopped', url: 'https://b.example/', title: '' },
  ]);
  progress!({ turn: 1, action: { type: 'done', value: 'booked' }, digestSummary: { url: 'https://a.example/paid', title: 'Paid', elementCount: 1 } });
  progress!({ turn: 2, action: { type: 'done', value: 'not really' }, rejected: true, digestSummary: { url: 'https://a.example/paid', title: 'Paid', elementCount: 1 } });
  ends[2]!('done');
  await settle();
  startPanelRun('panel-c', 'one more', 'https://c.example/', 43);
  progress!({ turn: 1, action: { type: 'stuck', value: 'a login wall' }, digestSummary: { url: 'https://c.example/', title: 'C', elementCount: 1 } });
  progress!({ turn: 2, action: { type: 'done', value: 'found it after all' }, digestSummary: { url: 'https://c.example/', title: 'C', elementCount: 1 } });
  ends[3]!('done');
  await settle();
  startPanelRun('panel-c', 'and the last', 'https://c.example/', 43);
  assert.deepEqual(starts[4]!.recentRuns?.map((r) => r.goal), ['and hotels there', 'book the flight you found', 'one more'], 'only the last three runs are handed on');
  assert.equal(starts[4]!.recentRuns![1]!.answer, 'booked', 'a refused done is not taken as the answer');
  assert.equal(starts[4]!.recentRuns![2]!.answer, 'found it after all', 'the last ending wins over an earlier stuck');
  progress!({ turn: 1, action: { type: 'stuck', value: 'a check I cannot pass' }, digestSummary: { url: 'https://c.example/', title: 'C', elementCount: 1 } });
  progress!({ turn: 2, action: { type: 'done', value: 'broken' }, error: 'the page went away', digestSummary: { url: 'https://c.example/', title: 'C', elementCount: 1 } });
  ends[4]!('stuck');
  await settle();
  startPanelRun('panel-c', 'try again', 'https://c.example/', 43);
  const last = starts[5]!.recentRuns!.at(-1)!;
  assert.deepEqual([last.outcome, last.answer], ['stuck', 'a check I cannot pass'], 'a stuck run hands on its reason, not a done that failed');
  ends[5]!('done');
  await settle();
});

test('the next run is handed the sites an earlier run read, from the last event that carries them, and none when it never had any', async () => {
  installFakeBridge();
  const starts: { recentRuns?: RecentRun[] }[] = [];
  const ends: ((result: string) => void)[] = [];
  let progress: ((p: RunProgress) => void) | null = null;
  Object.assign((window as unknown as { phonuxApp: object }).phonuxApp, {
    act: {
      start: (_g: string, _u: string, _w: number, options: { recentRuns?: RecentRun[] }) => {
        starts.push(options);
        return new Promise<string>((resolve) => ends.push(resolve));
      },
      cancel: () => Promise.resolve(),
      onProgress: (l: (p: RunProgress) => void) => ((progress = l), () => (progress = null)),
      onWall: () => () => undefined,
    },
  });
  const settle = () => new Promise((r) => setTimeout(r, 0));
  const summary = { url: 'https://a.example/', title: 'A', elementCount: 1 };
  startPanelRun('panel-a', 'compare', 'https://a.example/', 41);
  progress!({ turn: 1, digestSummary: summary, readSites: ['a.example'] });
  progress!({ turn: 2, action: { type: 'done', value: 'ok' }, digestSummary: summary, readSites: ['a.example', 'b.example'] });
  ends[0]!('done');
  await settle();
  startPanelRun('panel-a', 'again', 'https://a.example/', 41);
  assert.deepEqual(starts[1]!.recentRuns![0]!.read, ['a.example', 'b.example']);
  ends[1]!('stuck');
  await settle();
  startPanelRun('panel-a', 'once more', 'https://a.example/', 41);
  assert.equal(starts[2]!.recentRuns!.at(-1)!.read, undefined, 'a run whose events carried none hands on none, which the text treats as read elsewhere');
});

test('every event of a run carries the sites read so far, and a start from a site repeats only runs that stayed on it', async () => {
  const events: RunProgress[] = [];
  const deps: RunDeps = {
    openTarget: () => ({ webContents: {} as unknown as WebContents, shared: false }),
    navigate: async () => {},
    buildDigest: async () => page('https://www.shop.co.uk/a', 'Shop'),
    proposeAction: async (_g, _d, _h, opts?: ProposeActionOptions) => (seen.push(opts?.recentRuns), { type: 'done', value: 'ok' }),
    executeAction: async () => {},
    destroy: () => {},
  };
  const seen: (string | undefined)[] = [];
  const earlier: RecentRun = { goal: 'earlier', outcome: 'done', answer: 'SECRET-ANSWER', url: 'https://www.shop.co.uk/z', title: 'Z', read: ['shop.co.uk'] };
  await startRun('g', 'https://smile.shop.co.uk/', (p) => events.push(p as never), deps, undefined, { recentRuns: [earlier, { ...earlier, goal: 'other', answer: 'OTHER-ANSWER', read: ['shop.co.uk', 'mail.example'] }] });
  assert.ok(events.length > 0 && events.every((p) => p.readSites?.includes('shop.co.uk')), 'every event names the site read, by registrable name');
  assert.deepEqual(events.at(-1)!.readSites, ['shop.co.uk']);
  assert.ok(seen[0]!.includes('SECRET-ANSWER'), 'a run that stayed on the start site (a subdomain of it) is repeated in full');
  assert.ok(!seen[0]!.includes('OTHER-ANSWER'), 'a run that read a second site is not');
});
