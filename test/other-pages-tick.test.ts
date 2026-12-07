/** The person's say over which other pages the Assistant reads: the list, the tick, the hint and the ids a run is started with. Harness import stays FIRST. */
import { cleanup, click, installFakeBridge, mount } from './support/dom-harness.js';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import * as React from 'react';
import { OtherPagesBox } from '../renderer/OtherPagesBox.js';
import { mentionsOpenPages } from '../renderer/openPagesHint.js';
import { resetActRunsForTests, startRun } from '../renderer/actRuns.js';
import { resetDraftsForTests, setDraftForTests as setComposerDraft, useDraftMatches } from '../renderer/assistant/composerDraft.js';

afterEach(async () => {
  await cleanup();
  resetActRunsForTests();
  resetDraftsForTests();
});

const pages = [
  { panelId: 'p1', webContentsId: 11, title: 'Ridgeline 2 Boots, Peak Gear', site: 'peakgear.co.uk' },
  { panelId: 'p2', webContentsId: 12, title: 'Inbox (3)', site: 'mail.example.com' },
];

test('the hint appears for a goal that speaks of open pages and for no other, and ticks nothing', () => {
  for (const goal of ['Compare the boots on these pages with summitsupply.com', 'summarise my tabs', 'what is on the pages I have open', 'read all my open pages', 'use those panels']) {
    assert.equal(mentionsOpenPages(goal), true, goal);
  }
  for (const goal of ['find the cheapest boots', 'open the pricing page', 'summarise this page', 'list the pages of this site', '']) {
    assert.equal(mentionsOpenPages(goal), false, `negative control: ${goal}`);
  }
});

test('the box lists each page by title and site with nothing ticked, shows the hint only when asked, and reports ticks', async () => {
  const changes: string[][] = [];
  const view = (ticked: string[], hint: boolean) => React.createElement(OtherPagesBox, { pages, ticked, hint, onChange: (next: string[]) => changes.push(next) });
  const root = await mount(view([], false));
  assert.ok(root.textContent?.includes('Ridgeline 2 Boots, Peak Gear') && root.textContent.includes('peakgear.co.uk') && root.textContent.includes('mail.example.com'));
  const boxes = [...root.querySelectorAll<HTMLInputElement>('input[type=checkbox]')];
  assert.equal(boxes.length, 2);
  assert.ok(boxes.every((b) => !b.checked), 'nothing is ticked at the start');
  assert.equal(root.querySelector('[data-other-pages-hint]'), null, 'no hint for a goal that does not mention pages');
  await click(boxes[0]!);
  assert.deepEqual(changes, [['p1']]);

  const hinted = await mount(view(['p1'], true));
  assert.match(hinted.querySelector('[data-other-pages-hint]')?.textContent ?? '', /Tick the ones I may read\./);
  assert.equal([...hinted.querySelectorAll<HTMLInputElement>('input[type=checkbox]')].map((b) => b.checked).join(), 'true,false');
  await click(hinted.querySelectorAll('input[type=checkbox]')[0]!);
  assert.deepEqual(changes.at(-1), [], 'unticking removes the page');

  const empty = await mount(React.createElement(OtherPagesBox, { pages: [], ticked: [], hint: true, onChange: () => {} }));
  assert.equal(empty.innerHTML, '', 'with no other pages there is no box and no hint');
});

test('the draft answers the hint test without re-rendering on every key', async () => {
  let renders = 0;
  function Probe() {
    renders += 1;
    return React.createElement('i', { 'data-on': String(useDraftMatches('a1', mentionsOpenPages)) });
  }
  const root = await mount(React.createElement(Probe));
  const flip = async (text: string) => {
    const { act } = await import('react');
    await act(async () => setComposerDraft('a1', text));
  };
  await flip('compare');
  await flip('compare these');
  const before = renders;
  assert.equal(root.querySelector('i')?.getAttribute('data-on'), 'false');
  await flip('compare these pages');
  assert.equal(root.querySelector('i')?.getAttribute('data-on'), 'true');
  await flip('compare these pages please');
  assert.equal(renders, before + 1, 'typing on while the answer stays the same does not render again');
});

test('a run starts with the ticked webviews beside the listed ones, and with none when nothing is ticked', () => {
  installFakeBridge();
  const starts: { openPages?: number[]; readPages?: number[] }[] = [];
  Object.assign((window as unknown as { phonuxApp: object }).phonuxApp, {
    act: {
      start: (_g: string, _u: string, _w: number, options: { openPages?: number[]; readPages?: number[] }) => (starts.push(options), new Promise(() => {})),
      cancel: () => Promise.resolve(),
      onProgress: () => () => undefined,
      onWall: () => () => undefined,
    },
  });
  startRun('a', 'compare', 'https://a.example/', 1, undefined, [11, 12], [12]);
  startRun('a', 'compare', 'https://a.example/', 1, undefined, [11, 12]);
  assert.deepEqual([starts[0]!.openPages, starts[0]!.readPages], [[11, 12], [12]]);
  assert.deepEqual([starts[1]!.openPages, starts[1]!.readPages], [[11, 12], undefined]);
});
