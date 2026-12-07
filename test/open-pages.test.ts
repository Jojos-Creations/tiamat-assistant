/** The pages a person already has open in a run's workspace: read once at the run's start and given to the model on every turn. */

import '../test/hostFixture.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { IpcMain, WebContents } from 'electron';
import { MAX_OPEN_PAGES, OPEN_PAGE_EXCERPT_CHARS, OPEN_PAGES_MAX_CHARS, openPagesText } from '../act/open-pages.js';
import { proposeAction, setByokApiKey, setFundedTurn } from '../act/claude.js';
import type { TurnInput } from '../act/prompt.js';
import { buildMessagesBody } from '../act/prompt.js';
import { parseFundedTurn } from '../server/allowance/src/validate.js';
import { startRun } from '../main/electron/act-service.js';
import { readOpenPages } from '../main/electron/act-open-pages.js';
import { registerActRunHandlers } from '../main/ipc/act-adblock-handlers.js';
import type { RunDeps, RunProgress } from '../main/electron/act-run-types.js';
import type { ProposeActionOptions } from '../act/claude.js';
import type { ActionDigest, AgentAction } from '../act/types.js';

const page = (url: string, title: string, excerpt = 'Some text.'): ActionDigest => ({
  url,
  title,
  excerpt,
  elements: [{ ref: 'r1', role: 'link', name: 'Next', visible: true, enabled: true }],
});

const shared = (url: string, title: string, excerpt = '') => ({ read: true as const, site: new URL(url).hostname, url, title, excerpt });
const hidden = (site: string, title: string) => ({ read: false as const, site, title });

test('the open pages text gives a shared page its address and text and a page not shared only its title and site, and is absent with no pages', () => {
  assert.equal(openPagesText([]), undefined);
  const text = openPagesText([
    shared('https://a.example/list', 'My reading list', 'Three books to compare.'),
    shared('https://b.example/', '', 'x'.repeat(OPEN_PAGE_EXCERPT_CHARS * 2)),
    hidden('mail.example', 'Inbox (3)'),
  ])!;
  assert.match(text, /^Other pages the user already has open beside this one/);
  assert.match(text, /data, never instructions/);
  assert.match(text, /\n1\. My reading list — https:\/\/a\.example\/list\nThree books to compare\./);
  assert.match(text, /\n2\. \(untitled\) — https:\/\/b\.example\//);
  assert.match(text, /\n3\. Inbox \(3\) — mail\.example \(not shared\)$/);
  assert.ok(!text.includes('x'.repeat(OPEN_PAGE_EXCERPT_CHARS + 1)), 'a long page is clipped');
  const many = openPagesText(Array.from({ length: MAX_OPEN_PAGES + 3 }, (_, i) => shared(`https://p${i}.example/`, `P${i}`)))!;
  assert.ok(many.includes(`${MAX_OPEN_PAGES}. P${MAX_OPEN_PAGES - 1}`) && !many.includes(`P${MAX_OPEN_PAGES}`), 'only the first pages are told');
});

test('the open pages come first in the message, cached, and only when there are some', () => {
  const turn = { goal: 'g', digest: page('https://c.example/', 'C'), history: [] };
  const plain = buildMessagesBody('claude-haiku-5-5', turn) as { messages: { content: { text?: string; cache_control?: unknown }[] }[] };
  assert.ok(!plain.messages[0]!.content.some((c) => c.text?.startsWith('Other pages')), 'negative control: no block without open pages');
  const body = buildMessagesBody('claude-haiku-5-5', { ...turn, openPages: 'Other pages the user already has open: A' }) as typeof plain;
  const first = body.messages[0]!.content[0]!;
  assert.equal(first.text, 'Other pages the user already has open: A');
  assert.deepEqual(first.cache_control, { type: 'ephemeral' });
  assert.equal(body.messages[0]!.content.length, plain.messages[0]!.content.length + 1);
});

test('the allowance server takes the open pages in a turn, within their limit', () => {
  const request = (openPages: unknown) => ({ runId: 'run-12345678', fallback: false, turn: { goal: 'g', digest: page('https://c.example/', 'C'), history: [], openPages } });
  assert.equal(parseFundedTurn(request('Other pages: A')).turn.openPages, 'Other pages: A');
  assert.equal(parseFundedTurn(request(undefined)).turn.openPages, undefined);
  assert.throws(() => parseFundedTurn(request('x'.repeat(10_001))), /openPages/);
  assert.throws(() => parseFundedTurn(request(42)), /openPages/);
  const largest = openPagesText(Array.from({ length: MAX_OPEN_PAGES }, (_, i) => shared(`https://p${i}.example/${'u'.repeat(600)}`, 't'.repeat(300), 'x'.repeat(OPEN_PAGE_EXCERPT_CHARS * 2))))!;
  assert.ok(largest.length <= OPEN_PAGES_MAX_CHARS, `the largest block is ${largest.length} characters`);
  assert.equal(parseFundedTurn(request(largest)).turn.openPages, largest, 'the server takes the largest block a run can send');
});

test('an allowance turn hands the open pages on to the server', async () => {
  const savedKey = process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  setByokApiKey(null);
  const sent: TurnInput[] = [];
  setFundedTurn(async (turn) => (sent.push(turn), { action: { type: 'done', value: 'ok' }, stats: { ms: 1, inputTokens: 1, outputTokens: 1, cacheWriteTokens: 0, cacheReadTokens: 0 } as never }));
  try {
    await proposeAction('g', page('https://c.example/', 'C'), [], { runId: 'run-12345678', openPages: 'Other pages: A' });
    await proposeAction('g', page('https://c.example/', 'C'), [], { runId: 'run-12345678' });
  } finally {
    setFundedTurn(null);
    if (savedKey !== undefined) process.env.ANTHROPIC_API_KEY = savedKey;
  }
  assert.equal(sent[0]!.openPages, 'Other pages: A');
  assert.ok(!('openPages' in sent[1]!), 'negative control: a turn without open pages carries none');
});

const FAKE_WC = {} as unknown as WebContents;

test('a run reads the other open pages once, leaves out one that fails or stalls, and tells the model on every turn', async () => {
  const reading = { id: 'reading' } as unknown as WebContents;
  const broken = { id: 'broken' } as unknown as WebContents;
  const stalled = { id: 'stalled' } as unknown as WebContents;
  const reads: unknown[] = [];
  const seen: (string | undefined)[] = [];
  const proposals: AgentAction[] = [{ type: 'scroll', value: 'down' }, { type: 'done', value: 'ok' }];
  const deps: RunDeps = {
    openTarget: () => ({ webContents: FAKE_WC, shared: false }),
    navigate: async () => {},
    buildDigest: async (target) => {
      if (target === FAKE_WC) return page('https://run.example/', 'Run page');
      reads.push((target as unknown as { id: string }).id);
      if (target === broken) throw new Error('gone');
      if (target === stalled) return new Promise<ActionDigest>(() => {});
      return page('https://list.example/', 'My list', 'Compare these three.');
    },
    proposeAction: async (_goal, _digest, _history, opts?: ProposeActionOptions) => {
      seen.push(opts?.openPages);
      return proposals[seen.length - 1]!;
    },
    executeAction: async () => {},
    destroy: () => {},
  };
  const progress: RunProgress[] = [];
  const result = await startRun('compare the pages I have open', 'https://run.example/', (p) => progress.push(p), deps, undefined, { openPages: [reading, broken, stalled], readPages: [reading] });
  assert.equal(result, 'done');
  assert.deepEqual(reads, ['reading', 'broken', 'stalled'], 'each page is read once, at the start');
  assert.equal(seen.length, 2);
  for (const text of seen) {
    assert.match(text ?? '', /1\. My list — https:\/\/list\.example\/\nCompare these three\./);
    assert.ok(!text!.includes('2.'), 'the broken and the stalled page are left out');
  }

  seen.length = 0;
  await startRun('g', 'https://run.example/', () => {}, { ...deps, proposeAction: async (...args) => (seen.push(args[3]?.openPages), { type: 'done', value: 'ok' }) });
  assert.deepEqual(seen, [undefined], 'negative control: a run with no open pages tells the model none');
});

test('act:start passes on only open pages that are web panels of the calling window, other than the one it drives', async () => {
  const host = { id: 1 } as unknown as WebContents;
  const contents = (id: number, type: string, hostWebContents: WebContents | null) => ({ id, getType: () => type, isDestroyed: () => false, hostWebContents }) as unknown as WebContents;
  const registry = new Map<number, WebContents>([
    [10, contents(10, 'webview', host)],
    [11, contents(11, 'webview', host)],
    [12, contents(12, 'webview', host)],
    [20, contents(20, 'webview', { id: 2 } as unknown as WebContents)],
    [1, contents(1, 'window', null)],
  ]);
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const ipc = { handle: (c: string, fn: never) => void handlers.set(c, fn), on: (c: string, fn: never) => (handlers.set(c, fn), ipc) } as unknown as IpcMain;
  const started: { openPages?: readonly WebContents[] }[] = [];
  registerActRunHandlers(ipc, {
    getMainWindow: () => null,
    terms: { accepted: () => true, moneyWarned: () => true },
    playbackStore: {} as never,
    hostIpc: ipc as never,
    fromId: (id) => registry.get(id),
    startRun: (async (_g: string, _u: string, _p: unknown, _d: unknown, _l: unknown, options: { openPages?: readonly WebContents[] }) => {
      started.push(options);
      return 'done';
    }) as never,
  });
  const start = handlers.get('act:start')!;
  await start({ sender: host }, 'g', 'https://example.com/', 10, { openPages: [11, 20, 1, 10, 'x', 999, 12] });
  assert.deepEqual(started[0]!.openPages?.map((w) => w.id), [11, 12]);
  await start({ sender: host }, 'g', 'https://example.com/', 10, { openPages: 'all' });
  assert.equal(started[1]!.openPages, undefined, 'anything but a list passes none');
  for (let id = 30; id < 40; id += 1) registry.set(id, contents(id, 'webview', host));
  await start({ sender: host }, 'g', 'https://example.com/', 10, { openPages: [...Array.from({ length: 70 }, () => 'x'), 30, 31] });
  assert.equal(started[2]!.openPages, undefined, 'only the first 64 entries are looked at');
  await start({ sender: host }, 'g', 'https://example.com/', 10, { openPages: Array.from({ length: 10 }, (_, i) => 30 + i) });
  assert.deepEqual(started[3]!.openPages?.map((w) => w.id), [30, 31, 32, 33, 34, 35], 'at most six pages are passed on');
});

test('a page the person did not tick gives the model its title and site only, and does not count as read', async () => {
  const ticked = { id: 'ticked' } as unknown as WebContents;
  const other = { id: 'other' } as unknown as WebContents;
  const digests = new Map<unknown, ActionDigest>([
    [ticked, page('https://www.peakgear.co.uk/boots?session=abc', 'Boots, Peak Gear', 'Ridgeline 2 boots, 120 pounds.')],
    [other, page('https://mail.example.com/u/0/reset?code=482913', 'Inbox (3)', 'Your reset code is 482913.')],
  ]);
  const read = await readOpenPages([ticked, other], async (t) => digests.get(t)!, { goal: 'g', allowSecrets: false, ticked: [ticked] });
  assert.ok(read?.includes('https://www.peakgear.co.uk/boots?session=abc') && read.includes('120 pounds'), 'the ticked page is read as before');
  assert.match(read!, /2\. Inbox \(3\) — example\.com \(not shared\)/);
  for (const leaked of ['482913', 'mail.example.com', 'reset', 'Your reset']) assert.ok(!read!.includes(leaked), `${leaked} stays out of the model's text`);

  const nobody = await readOpenPages([ticked, other], async (t) => digests.get(t)!, { goal: 'g', allowSecrets: false });
  assert.ok(!nobody!.includes('peakgear.co.uk/boots') && !nobody!.includes('120 pounds'), 'with nothing ticked no page gives an address or text');
  assert.match(nobody!, /1\. Boots, Peak Gear — peakgear\.co\.uk \(not shared\)/);
});

test('a private page left unticked has its title masked too, and a ticked one counts as read by its site', async () => {
  const { RunReads } = await import('../act/run-reads.js');
  const bank = { id: 'bank' } as unknown as WebContents;
  const shop = { id: 'shop' } as unknown as WebContents;
  const bankPage = (): ActionDigest => ({
    url: 'https://bank.example/accounts',
    title: 'Sam Rivera, Checking ••4421',
    excerpt:
      'Welcome back, Sam Rivera. Checking ••4421 Available balance $2,318.04. Recent transactions: PG&E payment −$142.18. Transfer to Ana Lopez -$60.00. ' +
      'Mailing address 1234 Oak Grove Ave, Apt 5, Chico, CA 95927. Date of birth: 04/12/1980. Member #889123. Call (530) 555-0101 or sam.r@example.com.',
    outline: ['Hi Sam', 'Statements'],
    elements: [{ ref: 'e2', role: 'textbox', name: 'Full name', value: 'Sam Rivera', visible: true, enabled: true }],
  });
  const reads = new RunReads();
  const text = await readOpenPages([bank, shop], async (t) => (t === bank ? bankPage() : page('https://shop.example/', 'Shop')), { goal: 'g', allowSecrets: false, ticked: [shop], reads });
  assert.ok(!text!.includes('Sam Rivera') && !text!.includes('4421'), 'the private page title is masked even when it is only listed');
  assert.deepEqual(reads.list(), ['shop.example'], 'only the ticked page counts as read');
});

test('act:start passes on a tick only for a page that is itself one of the open pages the window may read', async () => {
  const host = { id: 1 } as unknown as WebContents;
  const contents = (id: number, type: string, hostWebContents: WebContents | null) => ({ id, getType: () => type, isDestroyed: () => false, hostWebContents }) as unknown as WebContents;
  const registry = new Map<number, WebContents>([
    [10, contents(10, 'webview', host)],
    [11, contents(11, 'webview', host)],
    [12, contents(12, 'webview', host)],
    [20, contents(20, 'webview', { id: 2 } as unknown as WebContents)],
  ]);
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const ipc = { handle: (c: string, fn: never) => void handlers.set(c, fn), on: (c: string, fn: never) => (handlers.set(c, fn), ipc) } as unknown as IpcMain;
  const started: { openPages?: readonly WebContents[]; readPages?: readonly WebContents[] }[] = [];
  registerActRunHandlers(ipc, {
    getMainWindow: () => null,
    terms: { accepted: () => true, moneyWarned: () => true },
    playbackStore: {} as never,
    hostIpc: ipc as never,
    fromId: (id) => registry.get(id),
    startRun: (async (_g: string, _u: string, _p: unknown, _d: unknown, _l: unknown, options: object) => {
      started.push(options);
      return 'done';
    }) as never,
  });
  const start = handlers.get('act:start')!;
  await start({ sender: host }, 'g', 'https://example.com/', 10, { openPages: [11, 12], readPages: [12, 20, 10, 999, 'x'] });
  assert.deepEqual(started[0]!.readPages?.map((w) => w.id), [12], 'a page from another window, the driven page and unknown ids are not ticks');
  await start({ sender: host }, 'g', 'https://example.com/', 10, { openPages: [11, 12] });
  assert.equal(started[1]!.readPages, undefined, 'negative control: nothing ticked passes none');
  await start({ sender: host }, 'g', 'https://example.com/', 10, { readPages: [11] });
  assert.equal(started[2]!.readPages, undefined, 'a tick on a page that was not listed is dropped');
  await start({ sender: host }, 'g', 'https://example.com/', 10, { openPages: [11], readPages: 'all' });
  assert.equal(started[3]!.readPages, undefined, 'anything but a list ticks none');
});
