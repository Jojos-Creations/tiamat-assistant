/**
 * What the Assistant asks the Browser for when it registers, read from the add-on's source under node with a stand-in
 * for `electron` and the context from test/support/lent-context.ts: the channels it opens and on which side, the seams
 * it registers, and that a wall event reaches the app window through the lent `window.sendEvent` on the channel the
 * window listens to. Whether the Browser then calls these seams is the Browser's to test.
 */
import './hostFixture.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lentContext, reversibleSecure } from './support/lent-context.js';
import { setStandInUserData, standInForElectron } from './support/electron-stand-in.js';

standInForElectron();
const { assistantAddon } = await import('../main.js');
const { emitWallEvent } = await import('../main/electron/actuate-walls.js');
const { prepareRunSession } = await import('../main/electron/run-session.js');

/** Every channel the add-on is expected to open for the app window to call. */
const INVOKED = [
  'act:start', 'act:cancel', 'act:listRuns', 'act:getRunScreenshot', 'act:pause-answer',
  'allowance:status', 'allowance:sign-in', 'allowance:sign-out', 'allowance:outcome', 'allowance:report',
  'allowance:share-domains', 'allowance:email-start', 'allowance:email-finish', 'allowance:join-alpha',
  'allowance:buy', 'allowance:daily-limit', 'allowance:reward-roll', 'allowance:success-rate',
  'keys:list', 'keys:save', 'keys:activate', 'keys:remove', 'local-ai:find', 'local-ai:use',
  'guarded-sites:list', 'guarded-sites:add', 'guarded-sites:remove', 'byok:status', 'model:get', 'model:set', 'model:can-choose', 'effort:get', 'effort:set', 'consent:get', 'consent:set',
];
/** The namespaces the add-on owns; a channel outside them is one the Browser owns and the add-on must not take. */
const OWN = /^(act|allowance|keys|local-ai|guarded-sites|byok|model|effort|consent|guest):/;

test('registering the Assistant opens exactly its channels, once each, and the Browser\'s ad blocking is not among them', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'register-channels-'));
  setStandInUserData(userData);
  const invoke: string[] = [];
  const on: string[] = [];
  const ipc = { handle: (c: string) => void invoke.push(c), on: (c: string) => void on.push(c), removeHandler: () => {} };
  const { ctx } = lentContext(userData, { secure: reversibleSecure, host: ipc, ipcMain: ipc });
  try {
    await assistantAddon.register(ctx);
  } finally {
    rmSync(userData, { recursive: true, force: true });
  }
  for (const channel of INVOKED) assert.ok(invoke.includes(channel), `missing ${channel}`);
  assert.equal(new Set(invoke).size, invoke.length, 'a channel was registered twice');
  assert.deepEqual([...invoke, ...on].filter((c) => !OWN.test(c)), [], 'every channel is in a namespace the Assistant owns');
  for (const ad of ['adblock:collapse-candidate', 'adblock:overlay-candidate']) assert.ok(![...invoke, ...on].includes(ad), `${ad} is ad blocking, which stays when the add-on is removed`);
  assert.ok(invoke.length >= INVOKED.length, `control: the registration opened ${invoke.length} channels, so the checks above read a real one`);
});

test('the Assistant registers one driven-page check, one startup task, one account link, its run partition and its removal hooks, and offers --act', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'register-seams-'));
  setStandInUserData(userData);
  const checks: Array<(pageId: number) => boolean> = [];
  const devFlags: string[] = [];
  const removal: string[] = [];
  const startup: string[] = [];
  const links: string[][] = [];
  const partitions: string[] = [];
  const { ctx } = lentContext(userData, {
    secure: reversibleSecure,
    registerDrivenPageCheck: (check: (pageId: number) => boolean) => void checks.push(check),
    registerDevEntry: (entry: { flag: string }) => void devFlags.push(entry.flag),
    registerRemovalHook: (id: string, what: string) => void removal.push(`${id}:${what}`),
    registerStartupTask: (task: unknown) => void startup.push(typeof task),
    registerAccountLink: (link: object) => void links.push(Object.keys(link).sort()),
    registerWebviewPartition: (entry: { partition: string }) => void partitions.push(entry.partition),
  });
  try {
    await assistantAddon.register(ctx);
  } finally {
    rmSync(userData, { recursive: true, force: true });
  }
  assert.equal(checks.length, 1, 'it registers one driven-page check');
  assert.deepEqual(checks.map((c) => c(1)), [false], 'with no run, no page is driven');
  assert.deepEqual(devFlags, ['--act']);
  assert.deepEqual(removal, ['assistant:saved runs and recordings', 'assistant:AI keys', 'assistant:sign-in and device key', 'assistant:guarded sites', 'assistant:settings'], 'every store it keeps is offered for removal');
  assert.deepEqual(startup, ['function'], 'one startup task');
  assert.deepEqual(links, [['answer', 'ask', 'finish', 'nonce', 'signedOut']], 'one account link');
  assert.deepEqual(partitions, ['assistant-run']);
});

test('a wall event is forwarded to the app window on act-wall through the lent sender, and to no one when there is no window', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'register-wall-'));
  setStandInUserData(userData);
  const sent = [] as unknown[][];
  let window = null as { webContents: { send: (...args: unknown[]) => void } } | null;
  const { ctx } = lentContext(userData, { secure: reversibleSecure, getMainWindow: () => window });
  try {
    await assistantAddon.register(ctx);
  } finally {
    rmSync(userData, { recursive: true, force: true });
  }
  emitWallEvent({ kind: 'test-wall' } as never);
  assert.equal(sent.length, 0, 'no window, so nothing to send to');
  window = { webContents: { send: (...args: unknown[]) => void sent.push(args) } };
  emitWallEvent({ kind: 'test-wall' } as never);
  assert.deepEqual(sent, [['addons:event', 'act-wall', { kind: 'test-wall' }]]);
});

test('preparing the run session loads the content blocker the Browser lent, on that session', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'register-blocker-'));
  setStandInUserData(userData);
  const blockerSessions: string[] = [];
  const { ctx } = lentContext(userData, { secure: reversibleSecure, loadContentBlocker: async (ses: { name: string }) => void blockerSessions.push(ses.name) });
  try {
    await assistantAddon.register(ctx);
  } finally {
    rmSync(userData, { recursive: true, force: true });
  }
  assert.deepEqual(blockerSessions, [], 'control: registering loads the blocker into no session');
  const session = { name: 'run-session', setPermissionRequestHandler: () => {}, setPermissionCheckHandler: () => {}, on: () => {}, extensions: { getAllExtensions: () => [] } };
  await prepareRunSession(session as never, () => {});
  assert.deepEqual(blockerSessions, ['run-session'], 'the run\'s pages are blocked like the person\'s own');
});
