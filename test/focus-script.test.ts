/** addons/assistant/main/electron/focus-script.ts, run against jsdom: which element the phone panel scrolls to and outlines. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { FOCUS_HIGHLIGHT_MS, focusScript } from '../main/electron/focus-script.js';

/** jsdom lays nothing out: every element gets a rect sized by its text, except `[hidden]` ones and their children, which get none. */
function page(html: string) {
  const dom = new JSDOM(`<!doctype html><body>${html}</body>`, { runScripts: 'outside-only' });
  const { window } = dom;
  const scrolled: Element[] = [];
  window.Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this);
  };
  window.Element.prototype.getBoundingClientRect = function (this: Element) {
    const gone = this.closest('[hidden]');
    const w = gone ? 0 : 10 + (this.textContent ?? '').length;
    return { width: w, height: gone ? 0 : 20, top: 0, left: 0, right: w, bottom: 20, x: 0, y: 0, toJSON() {} } as DOMRect;
  };
  // innerText is not implemented by jsdom.
  Object.defineProperty(window.HTMLElement.prototype, 'innerText', { get() { return this.textContent; } });
  const run = (label: string): boolean => window.eval(focusScript(label)) as boolean;
  return { window, scrolled, run };
}

test('exact text beats text that merely contains the label, and the smallest element wins', () => {
  const { window, scrolled, run } = page('<nav><a id="a" href="#">Menu</a></nav><p id="p">Open the Menu for more</p>');
  assert.equal(run('menu'), true);
  assert.equal(scrolled.length, 1);
  assert.equal(scrolled[0], window.document.getElementById('a'));
});

test('of nested elements with the same text, the innermost one is outlined', () => {
  const { window, scrolled, run } = page('<button id="b"><span id="s">Search</span></button>');
  assert.equal(run('Search'), true);
  assert.equal(scrolled[0], window.document.getElementById('s'));
});

test('a text-less control is found by aria-label, placeholder, alt or title', () => {
  for (const html of [
    '<button id="x" aria-label="Open menu"></button>',
    '<input id="x" placeholder="Open menu">',
    '<img id="x" alt="Open menu">',
    '<div id="x" title="Open menu"></div>',
  ]) {
    const { window, scrolled, run } = page(html);
    assert.equal(run('Open menu'), true, html);
    assert.equal(scrolled[0], window.document.getElementById('x'), html);
  }
});

test('a hidden element is not a match, and a miss scrolls nothing', () => {
  const { scrolled, run } = page('<div hidden><a>Menu</a></div><p>Other</p>');
  assert.equal(run('Menu'), false);
  assert.equal(run(''), false);
  assert.equal(scrolled.length, 0);
});

test('the match is outlined, then its inline style is restored', async () => {
  const { window, run } = page('<a id="a" href="#" style="outline: 1px dotted red">Menu</a>');
  const mock = (await import('node:test')).mock;
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    window.setTimeout = setTimeout as never;
    assert.equal(run('Menu'), true);
    const a = window.document.getElementById('a')!;
    assert.match(a.style.outline, /3px solid/);
    mock.timers.tick(FOCUS_HIGHLIGHT_MS);
    assert.equal(a.style.outline, '1px dotted red');
  } finally {
    mock.timers.reset();
  }
});

test('a ring stays past the moment a mark lasts, a second ring moves it, and the release gives the page its own outline back', async () => {
  const { window } = page('<a id="a" href="#" style="outline: 1px dotted red">Pay now</a><a id="b" href="#">Pay later</a>');
  const { RELEASE_SCRIPT } = await import('../main/electron/pause-ring.js');
  const mock = (await import('node:test')).mock;
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    window.setTimeout = setTimeout as never;
    const [a, b] = ['a', 'b'].map((id) => window.document.getElementById(id)!);
    assert.equal(window.eval(focusScript('Pay now', '#fb8b5c')), true);
    mock.timers.tick(FOCUS_HIGHLIGHT_MS * 3);
    assert.match(a.style.outline, /3px solid/, 'still ringed after the plain mark would have gone');
    assert.equal(a.style.getPropertyPriority('outline'), 'important');
    window.eval(focusScript('Pay later', '#fb8b5c'));
    assert.equal(a.style.outline, '1px dotted red', 'one ring at a time');
    assert.match(b.style.outline, /3px solid/);
    window.eval(RELEASE_SCRIPT);
    assert.equal(b.style.outline, '', 'the release leaves no ring');
    window.eval(RELEASE_SCRIPT);
    assert.equal(a.style.outline, '1px dotted red', 'and a second release changes nothing');
  } finally {
    mock.timers.reset();
  }
});
