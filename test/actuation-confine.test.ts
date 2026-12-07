/** The hidden --act window denies pop-ups and any navigation that is not a web page, and reports the moves a page makes by itself to the run that holds it. */

import './hostFixture.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { confineActuationWindow } from '../main/electron/actuation-confine.js';
import { guardNavigation } from '../main/electron/actuation-hooks.js';
import type { PageMove } from '../main/electron/act-nav-hooks.js';

type Listener = (event: Record<string, unknown> & { preventDefault: () => void }, ...rest: unknown[]) => void;

function fakeContents(page = 'https://a.example/') {
  let openHandler: (() => { action: string }) | null = null;
  const listeners = new Map<string, Listener>();
  const main = { processId: 1, routingId: 10 };
  const contents = {
    setWindowOpenHandler: (h: () => { action: string }) => {
      openHandler = h;
    },
    on: (name: string, l: Listener) => {
      listeners.set(name, l);
    },
    getURL: () => page,
    mainFrame: main,
  } as unknown as Parameters<typeof confineActuationWindow>[0];
  /** True when the listener prevented the event. */
  const fire = (name: string, details: Record<string, unknown>, ...rest: unknown[]): boolean => {
    let prevented = false;
    listeners.get(name)!({ ...details, preventDefault: () => (prevented = true) }, ...rest);
    return prevented;
  };
  return {
    contents,
    main,
    open: () => openHandler!(),
    navigate: (url: string) => fire('will-navigate', { url }, url),
    fire,
  };
}

test('window.open is denied and only http(s) navigation goes through', () => {
  const f = fakeContents();
  confineActuationWindow(f.contents);
  assert.deepEqual(f.open(), { action: 'deny' });
  assert.equal(f.navigate('https://example.com/'), false, 'positive control: a web page may load');
  assert.equal(f.navigate('http://example.com/'), false);
  for (const bad of ['file:///etc/passwd', 'data:text/html,<h1>x</h1>', 'javascript:alert(1)', 'chrome://settings', 'not a url']) {
    assert.equal(f.navigate(bad), true, `${bad} is blocked`);
  }
});

test('with no run holding the window nothing is judged, so a page moves as it always did', () => {
  const f = fakeContents();
  confineActuationWindow(f.contents);
  assert.equal(f.fire('will-redirect', { url: 'https://b.example/', isMainFrame: true }), false);
  assert.equal(f.fire('will-frame-navigate', { url: 'https://b.example/', isMainFrame: false, frame: { url: 'https://a.example/f' }, initiator: f.main }), false);
});

test('a run that holds the window sees script moves, redirects and frame moves before their requests go, and its refusal prevents them', () => {
  const f = fakeContents();
  confineActuationWindow(f.contents);
  const seen: PageMove[] = [];
  const release = guardNavigation(f.contents, (move) => {
    seen.push(move);
    return !move.url.includes('evil');
  });
  assert.equal(f.navigate('https://evil.example/x'), true, 'a script location change');
  assert.equal(f.fire('will-redirect', { url: 'https://evil.example/r', isMainFrame: true }), true, 'a server redirect of the main frame');
  assert.equal(f.fire('will-frame-navigate', { url: 'https://evil.example/post', isMainFrame: false, frame: { url: 'about:blank' }, initiator: f.main }), true, 'a form posting into a frame that already has a page');
  assert.deepEqual(seen.map((m) => [m.kind, m.url, m.from, m.steered]), [
    ['navigate', 'https://evil.example/x', 'https://a.example/', undefined],
    ['redirect', 'https://evil.example/r', 'https://a.example/', undefined],
    ['frame', 'https://evil.example/post', 'https://a.example/', true],
  ]);
  assert.equal(f.navigate('https://b.example/'), false, 'control: a move the guard allows goes');

  release();
  assert.equal(f.navigate('https://evil.example/x'), false, 'after the run lets go nothing is judged');
});

test('only the main frame\'s redirects are judged, and a frame is judged as steered only when it has a page and the main frame started the move', () => {
  const f = fakeContents();
  confineActuationWindow(f.contents);
  const seen: PageMove[] = [];
  guardNavigation(f.contents, (move) => (seen.push(move), true));
  f.fire('will-redirect', { url: 'https://ads.example/r', isMainFrame: false });
  assert.deepEqual(seen, [], 'a frame\'s own redirect is not the run\'s business');
  f.fire('will-frame-navigate', { url: 'https://b.example/', isMainFrame: true, frame: { url: 'https://a.example/' }, initiator: f.main });
  assert.deepEqual(seen, [], 'the main frame\'s moves arrive as will-navigate');
  f.fire('will-frame-navigate', { url: 'https://ads.example/slot', isMainFrame: false, frame: { url: '' }, initiator: f.main });
  f.fire('will-frame-navigate', { url: 'https://ads.example/inner', isMainFrame: false, frame: { url: 'https://ads.example/slot' }, initiator: { processId: 2, routingId: 3 } });
  f.fire('will-frame-navigate', { url: 'https://b.example/post', isMainFrame: false, frame: { url: 'https://ads.example/slot' }, initiator: f.main });
  assert.deepEqual(seen.map((m) => m.steered), [false, false, true], 'a new frame and a frame\'s own move are not steered; the main frame posting into one is');
});
