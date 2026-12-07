import './hostFixture.js';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { closeRunView, noteRunViewAttached, openRunView, panelOfRunView, runViewWanted, type ViewContents } from '../main/electron/run-view.js';

interface Fake extends ViewContents {
  sent: { channel: string; args: unknown[] }[];
  url: string;
  destroy(): void;
}

function fake(id: number, host?: Fake): Fake {
  let destroyed = false;
  const listeners: (() => void)[] = [];
  const f: Fake = {
    id,
    hostWebContents: host ?? null,
    sent: [],
    url: '',
    isDestroyed: () => destroyed,
    getURL: () => f.url,
    send: (channel, ...args) => void f.sent.push({ channel, args }),
    once: (_event, listener) => void listeners.push(listener),
    destroy: () => {
      destroyed = true;
      for (const l of listeners) l();
    },
  };
  return f;
}

afterEach(() => closeRunView(5));

test('a run view is wanted from the ask until its guest attaches, and only the window that asked can attach it', async () => {
  const window = fake(1);
  const panel = fake(2, window);
  assert.equal(runViewWanted(window), false);
  const opened = openRunView(panel, 1_000);
  assert.equal(runViewWanted(window), true);
  assert.equal(runViewWanted(fake(77)), false, 'another window is refused before its guest exists');
  assert.deepEqual(window.sent, [{ channel: 'addons:event', args: ['act-run-view', { panelWebContentsId: 2, open: true }] }]);

  assert.equal(noteRunViewAttached(fake(9, fake(77))), false, 'a view another window made is not the run\'s');
  assert.equal(runViewWanted(window), true);
  const view = fake(3, window);
  assert.equal(noteRunViewAttached(view), true);
  assert.equal(await opened, view);
  assert.equal(runViewWanted(window), false, 'one view per run');
  assert.equal(noteRunViewAttached(fake(4, window)), false);
  assert.equal(panelOfRunView(3), 2);
  assert.equal(panelOfRunView(4), undefined);
});

test('a view that never attaches fails the ask and stops being wanted', async () => {
  const window = fake(1);
  await assert.rejects(openRunView(fake(2, window), 20), /did not attach/);
  assert.equal(runViewWanted(window), false);
  assert.equal(window.sent.at(-1)?.args[1] && (window.sent.at(-1)!.args[1] as { open: boolean }).open, false, 'the panel is told to drop it');
});

test('a panel with no window cannot be given one', async () => {
  await assert.rejects(openRunView(fake(2), 20), /no window/);
  assert.equal(runViewWanted(fake(1)), false);
});

test('closing tells the panel which page the view ended on and waits for the guest to go', async () => {
  const window = fake(1);
  const opened = openRunView(fake(2, window), 1_000);
  const view = fake(3, window);
  noteRunViewAttached(view);
  await opened;
  view.url = 'https://shop.example/basket';
  let closed = false;
  const closing = closeRunView(2_000).then(() => (closed = true));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(closed, false, 'the guest is still there');
  assert.deepEqual(window.sent.at(-1)?.args[1], { panelWebContentsId: 2, open: false, url: 'https://shop.example/basket' });
  view.destroy();
  await closing;
  assert.equal(closed, true);
  assert.equal(panelOfRunView(3), undefined);
});

test('a view that is not on a web page leaves no address to offer', async () => {
  const window = fake(1);
  const opened = openRunView(fake(2, window), 1_000);
  const view = fake(3, window);
  noteRunViewAttached(view);
  await opened;
  view.url = 'about:blank';
  view.destroy();
  await closeRunView();
  assert.deepEqual(window.sent.at(-1)?.args[1], { panelWebContentsId: 2, open: false });
});
