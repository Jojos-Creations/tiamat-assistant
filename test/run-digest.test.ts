/**
 * An adventure's pins in the renderer: the model's accepted pins and the person's Pin button collect on the run, and
 * the digest panel's saved params keep only web pages. The harness import must stay first (it installs the jsdom globals).
 */
import { installFakeBridge } from './support/dom-harness.js';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type { PanelSummary } from 'phonux';
import { isPinned, resetActRunsForTests, startRun, togglePin, useActRuns, type ActRun } from '../renderer/actRuns.js';
import { formatReceiptAction } from '../renderer/ActReceipt.js';
import { digestParamsOf } from '../renderer/RunDigestPanel.js';
import type { RunProgress } from '../main/electron/act-run-types.js';

afterEach(() => resetActRunsForTests());

async function latestRun(): Promise<ActRun> {
  const { createElement } = await import('react');
  const { mount } = await import('./support/dom-harness.js');
  let seen: readonly ActRun[] = [];
  const Probe = () => {
    seen = useActRuns();
    return null;
  };
  await mount(createElement(Probe));
  return seen[seen.length - 1]!;
}

/** A fake act bridge whose progress the test sends, and whose run ends when `finish` is called. */
function fakeAct() {
  let send: (p: RunProgress) => void = () => {};
  let finish: (r: 'done') => void = () => {};
  installFakeBridge();
  Object.assign((window as unknown as { phonuxApp: object }).phonuxApp, {
    act: {
      start: () => new Promise((resolve) => (finish = resolve)),
      cancel: () => Promise.resolve(),
      onProgress: (l: (p: RunProgress) => void) => ((send = l), () => {}),
      onWall: () => () => {},
    },
  });
  return { send: (p: RunProgress) => send(p), finish: () => finish('done') };
}

const at = (url: string, title: string) => ({ url, title, elementCount: 3 });

test('accepted pins collect on the run with their note and picture; refused ones do not', async () => {
  const act = fakeAct();
  startRun('panel-1', 'find a cheap lamp', 'https://shop.example/', 7);
  act.send({ turn: 1, action: { type: 'pin', value: 'cheapest: $12' }, digestSummary: at('https://shop.example/a', 'Lamp A'), screenshot: 'data:image/png;base64,AAA' });
  act.send({ turn: 2, action: { type: 'pin', value: 'again' }, digestSummary: at('https://shop.example/a', 'Lamp A'), error: 'this page is already pinned' });
  act.send({ turn: 3, action: { type: 'click', ref: 'r1' }, digestSummary: at('https://shop.example/b', 'Lamp B') });
  const run = await latestRun();
  assert.deepEqual(run.pins, [{ url: 'https://shop.example/a', title: 'Lamp A', by: 'assistant', note: 'cheapest: $12', screenshot: 'data:image/png;base64,AAA' }]);
  assert.equal(formatReceiptAction(run.receipt[0]!), 'Pinned: cheapest: $12');
});

test('the Pin button pins the page during the run, a second press unpins it, and it does nothing once the run is over', async () => {
  const act = fakeAct();
  startRun('panel-1', 'g', 'https://shop.example/', 7);
  act.send({ turn: 1, action: { type: 'click', ref: 'r1' }, digestSummary: at('https://shop.example/b', 'Lamp B'), screenshot: 'data:image/png;base64,BBB' });
  togglePin('panel-1', { url: 'https://shop.example/b', title: 'Lamp B' });
  let run = await latestRun();
  assert.deepEqual(run.pins, [{ url: 'https://shop.example/b', title: 'Lamp B', by: 'you', screenshot: 'data:image/png;base64,BBB' }]);
  assert.ok(isPinned(run, 'https://shop.example/b'));
  togglePin('panel-1', { url: 'https://shop.example/b', title: 'Lamp B' });
  run = await latestRun();
  assert.equal(run.pins.length, 0);
  act.finish();
  await new Promise((r) => setTimeout(r, 10));
  togglePin('panel-1', { url: 'https://shop.example/b', title: 'Lamp B' });
  run = await latestRun();
  assert.equal(run.phase, 'done');
  assert.equal(run.pins.length, 0, 'pins are for the adventure in flight');
});

test("a digest's saved params keep only web pages and known fields", () => {
  const panel = {
    id: 'digest-1',
    params: {
      run: 'u1',
      goal: 'find a lamp',
      outcome: 'Lamp A, $12',
      pins: [
        { url: 'https://shop.example/a', title: 'Lamp A', note: 'cheapest', by: 'assistant' },
        { url: 'javascript:alert(1)', title: 'bad' },
        { url: 'https://shop.example/b', title: 'Lamp B', by: 'you', extra: 1 },
        'junk',
      ],
    },
  } as unknown as PanelSummary;
  assert.deepEqual(digestParamsOf(panel), {
    run: 'u1',
    goal: 'find a lamp',
    outcome: 'Lamp A, $12',
    pins: [
      { url: 'https://shop.example/a', title: 'Lamp A', note: 'cheapest', by: 'assistant' },
      { url: 'https://shop.example/b', title: 'Lamp B', by: 'you' },
    ],
  });
  assert.deepEqual(digestParamsOf({ id: 'x' } as PanelSummary), { run: '', goal: '', pins: [] });
});
