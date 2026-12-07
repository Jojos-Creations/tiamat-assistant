/** Settings' "Assistant recordings" section against a fake bridge. Harness import stays FIRST. */
import { cleanup, click, installFakeBridge, mount, settle } from './support/dom-harness.js';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { PanelDisclosure } from '../renderer/recordings/RecordingLine.js';
import { DISCLOSURE } from '../renderer/runChoices.js';
import { RecordingsSection } from '../renderer/recordings/RecordingsSection.js';
import { RECORDINGS as T } from '../renderer/recordings/recordingsStrings.js';

afterEach(async () => {
  await cleanup();
});

const DAY = 24 * 60 * 60 * 1000;
type Days = 0 | 1 | 7 | 30;
const MB = 1024 * 1024;

function rig(opts: { days?: Days; keyStore?: boolean; runs?: { startedAt: string; bytes: number }[]; clear?: () => Promise<boolean>; set?: () => Promise<void> } = {}) {
  installFakeBridge();
  const seen = { set: [] as Days[], clear: 0 };
  const runs = (opts.runs ?? []).map((r, i) => ({ runId: `r${i}`, goal: 'g', url: 'https://example.com', turnCount: 1, ...r }));
  const app = (globalThis.window as unknown as { phonuxApp: Record<string, unknown> }).phonuxApp;
  app.act = { listRuns: async () => runs };
  app.recordings = {
    getKeepDays: async () => opts.days ?? 0,
    setKeepDays: (d: Days) => (seen.set.push(d), opts.set ? opts.set() : Promise.resolve()),
    clear: () => (seen.clear++, opts.clear ? opts.clear() : Promise.resolve(true)),
    keyStoreAvailable: async () => opts.keyStore ?? true,
  };
  return seen;
}
const q = (name: string) => document.querySelector(`[data-recordings-${name}]`);
const select = () => q('keep') as HTMLSelectElement;
async function pick(value: string): Promise<void> {
  const el = select();
  const { act } = await import('react');
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!;
    setter.call(el, value);
    el.dispatchEvent(new (el.ownerDocument.defaultView as unknown as typeof globalThis).Event('change', { bubbles: true }));
  });
  await settle();
}

test('RC1 a new install shows Do not record with its four choices, and no saved-run line', async () => {
  rig();
  await mount(createElement(RecordingsSection));
  await settle();
  assert.equal(select().value, '0');
  assert.deepEqual([...select().options].map((o) => o.textContent), [T.off, '1 day', '7 days', '30 days']);
  assert.equal(q('lines')?.textContent, T.statusOff(false));
  assert.equal((q('clear') as HTMLButtonElement).disabled, true, 'nothing to clear');
});

test('RC2 it shows the count, the size and the days left for the oldest run', async () => {
  rig({ days: 7, runs: [{ startedAt: new Date(Date.now() - 2 * DAY).toISOString(), bytes: 20 * MB }, { startedAt: new Date(Date.now() - 1 * DAY).toISOString(), bytes: 21 * MB }] });
  await mount(createElement(RecordingsSection));
  await settle();
  assert.equal(select().value, '7');
  assert.equal(q('lines')?.textContent, `2 runs saved, 41 MB. The oldest is deleted in 5 days.`);
});

test('RC3 7 days with nothing saved says so', async () => {
  rig({ days: 7 });
  await mount(createElement(RecordingsSection));
  await settle();
  assert.equal(q('lines')?.textContent, T.empty);
});

test('RC4 choosing a time sends it once, and a failed save puts the old choice back and says so', async () => {
  const seen = rig({ days: 7 });
  await mount(createElement(RecordingsSection));
  await settle();
  await pick('1');
  assert.deepEqual(seen.set, [1]);
  assert.equal(select().value, '1');
  await pick('0');
  assert.deepEqual(seen.set, [1, 0]);
  await cleanup();
  const failing = rig({ days: 30, set: () => Promise.reject(new Error('no')) });
  await mount(createElement(RecordingsSection));
  await settle();
  await pick('1');
  assert.deepEqual(failing.set, [1]);
  assert.equal(select().value, '30');
  assert.equal(q('status')?.textContent, T.saveFailed);
});

test('RC5 Clear recordings only asks, Cancel clears nothing, and Delete recordings clears once', async () => {
  const seen = rig({ days: 7, runs: [{ startedAt: new Date().toISOString(), bytes: MB }, { startedAt: new Date().toISOString(), bytes: MB }, { startedAt: new Date().toISOString(), bytes: MB }] });
  await mount(createElement(RecordingsSection));
  await settle();
  await click(q('clear')!);
  assert.equal(seen.clear, 0, 'the first press only asks');
  assert.match(document.body.textContent ?? '', /Delete all 3 recordings now\. This cannot be undone\./);
  await click(q('cancel')!);
  assert.equal(seen.clear, 0);
  await click(q('clear')!);
  await click(q('confirm')!);
  await settle();
  assert.equal(seen.clear, 1);
  assert.equal(q('status')?.textContent, T.cleared);
});

test('RC5b Do not record with earlier runs on disk says they are kept and offers to delete them', async () => {
  const seen = rig({ days: 0, runs: [{ startedAt: new Date().toISOString(), bytes: MB }] });
  await mount(createElement(RecordingsSection));
  await settle();
  assert.ok(q('lines')?.textContent?.startsWith(T.statusOff(true)), 'must not claim nothing is saved');
  assert.doesNotMatch(q('lines')?.textContent ?? '', /No pictures of runs are saved/);
  const button = q('clear') as HTMLButtonElement;
  assert.equal(button.textContent, 'Delete saved recordings');
  assert.equal(button.disabled, false);
  await click(button);
  await click(q('confirm')!);
  await settle();
  assert.equal(seen.clear, 1);
});

test('RC6 a clear that fails says so', async () => {
  for (const answer of [async () => false, () => Promise.reject(new Error('gone'))]) {
    rig({ days: 7, runs: [{ startedAt: new Date().toISOString(), bytes: MB }], clear: answer });
    await mount(createElement(RecordingsSection));
    await settle();
    await click(q('clear')!);
    await click(q('confirm')!);
    await settle();
    assert.equal(q('status')?.textContent, T.failed);
    await cleanup();
  }
});

test('RC7 with no key store the choice is disabled and one line says why', async () => {
  rig({ days: 7, keyStore: false });
  await mount(createElement(RecordingsSection));
  await settle();
  assert.equal(select().disabled, true);
  assert.equal(q('lines')?.textContent, T.statusNoKeyStore);
});

test('RC8 a bridge without the recordings calls draws nothing', async () => {
  installFakeBridge();
  await mount(createElement(RecordingsSection));
  await settle();
  assert.equal(q('section'), null);
});

test('RC9 every string uses only letters, digits, spaces, commas and periods', () => {
  const ok = (s: string) => /^[A-Za-z0-9 ,.]+$/.test(s);
  const all = [T.title, T.about, T.keepLabel, T.off, T.days(1), T.days(7), T.shorterNote, T.empty, T.saved(1, 1), T.saved(3, 41), T.oldest(0), T.oldest(1), T.oldest(5), T.statusOff(false), T.statusOff(true), T.statusNoKeyStore, T.clear, T.question(1), T.question(3), T.confirm, T.cancel, T.cleared, T.failed, T.saveFailed, T.goalLine(1), T.goalLine(7)];
  for (const s of all) assert.ok(ok(s), s);
  assert.equal(ok('Not allowed: a colon, a dash - or a semicolon;'), false, 'control: the check can fail');
});

const line = () => document.querySelector('[data-recording-line]')?.textContent ?? null;

test('RL1 the line under the goal field names the days when recording is on, and is absent otherwise', async () => {
  for (const [days, expected] of [[7, 'A picture of each step is also kept on this computer for 7 days, apart from private pages. Change this in Settings.'], [1, 'A picture of each step is also kept on this computer for 1 day, apart from private pages. Change this in Settings.'], [30, "30"], [0, null]] as const) {
    rig({ days });
    await mount(createElement(PanelDisclosure, { text: DISCLOSURE }));
    await settle();
    if (days === 30) assert.match(line() ?? '', /for 30 days,/);
    else assert.equal(line(), expected, `days ${days}`);
    assert.equal(document.querySelector('[data-run-disclosure]')?.textContent, DISCLOSURE, 'the Anthropic line is unchanged and separate');
    await cleanup();
  }
});

test('RL2 no line while the answer is pending, with no recordings bridge, or with no key store', async () => {
  rig({ days: 7 });
  (globalThis.window as unknown as { phonuxApp: { recordings: { getKeepDays: () => Promise<never> } } }).phonuxApp.recordings.getKeepDays = () => new Promise<never>(() => {});
  await mount(createElement(PanelDisclosure, { text: DISCLOSURE }));
  await settle();
  assert.equal(line(), null, 'pending');
  await cleanup();
  installFakeBridge();
  await mount(createElement(PanelDisclosure, { text: DISCLOSURE }));
  await settle();
  assert.equal(line(), null, 'no bridge block');
  await cleanup();
  rig({ days: 7, keyStore: false });
  await mount(createElement(PanelDisclosure, { text: DISCLOSURE }));
  await settle();
  assert.equal(line(), null, 'no key store');
});

test('RL4 changing the time in Settings changes the line at once', async () => {
  rig({ days: 7 });
  await mount(createElement('div', null, createElement(RecordingsSection), createElement(PanelDisclosure, { text: DISCLOSURE })));
  await settle();
  assert.match(line() ?? '', /for 7 days,/);
  await pick('1');
  assert.match(line() ?? '', /for 1 day,/);
  await pick('0');
  assert.equal(line(), null);
});
