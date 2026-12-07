/** The digest script lists controls a script drives without a link or button tag: a calendar's next arrow, a draggable box. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { digestScriptFor } from '../main/electron/digest-script.js';

interface Row {
  ref: string;
  role: string;
  name: string;
}

function digestOf(html: string): Row[] {
  const { window } = new JSDOM(`<!doctype html><body>${html}</body>`, { runScripts: 'outside-only', pretendToBeVisual: true });
  // jsdom has no layout: every element is given a box and an offset parent so it counts as on screen.
  Object.defineProperty(window.HTMLElement.prototype, 'offsetParent', { get() { return this.parentNode; } });
  Object.defineProperty(window.HTMLElement.prototype, 'innerText', { get() { return this.textContent; } });
  (window.Element.prototype as unknown as { checkVisibility: () => boolean }).checkVisibility = () => true;
  window.Element.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, width: 60, height: 20, top: 0, left: 0, right: 60, bottom: 20, toJSON: () => ({}) });
  const raw = window.eval(digestScriptFor()) as unknown;
  const digest = (typeof raw === 'string' ? JSON.parse(raw) : raw) as { elements: Row[] };
  return digest.elements;
}

test('an anchor with no href and a data handler is listed, as a control named by its text', () => {
  const rows = digestOf('<div><a class="next" data-handler="next" data-event="click" title="Next"><span>Next</span></a><a href="#">15</a></div>');
  assert.ok(rows.some((r) => r.name === 'Next'), `the next arrow is listed: ${JSON.stringify(rows)}`);
  assert.ok(rows.some((r) => r.name === '15' && r.role === 'link'), 'a real link is still a link');
});

test('a draggable box with a letter in it is listed', () => {
  const rows = digestOf('<div id="a" draggable="true"><header>A</header></div><div id="b" draggable="true"><header>B</header></div>');
  assert.deepEqual(rows.map((r) => r.name).sort(), ['A', 'B']);
});

test('a named anchor and plain text are not controls', () => {
  const rows = digestOf('<p>hello there</p><a name="top">Top of page</a><div>just a box</div>');
  assert.equal(rows.length, 0, JSON.stringify(rows));
});

test('role-less jQuery UI style boxes are listed, as draggable or dropzone', () => {
  const rows = digestOf(`
    <div class="ui-widget-content ui-draggable ui-draggable-handle"><p>Drag me to my target</p></div>
    <div class="ui-widget-header ui-droppable"><p>Drop here</p></div>
    <div class="drop-zone">Basket</div>
    <div class="dropzone">Bin</div>
    <ul class="ui-sortable"><li class="ui-sortable-handle">Item 1</li><li class="ui-sortable-handle">Item 2</li></ul>
    <div aria-grabbed="false">Card A</div>
    <div aria-dropeffect="move">Slot B</div>
    <div style="cursor:move">Mover</div>
    <div style="cursor:grab">Grabber</div>`);
  const roleOf = (name: string) => rows.find((r) => r.name === name)?.role;
  assert.equal(roleOf('Drag me to my target'), 'draggable', JSON.stringify(rows));
  assert.equal(roleOf('Drop here'), 'dropzone');
  assert.equal(roleOf('Basket'), 'dropzone');
  assert.equal(roleOf('Bin'), 'dropzone');
  assert.equal(roleOf('Item 1'), 'draggable');
  assert.equal(rows.filter((r) => /^Item/.test(r.name)).length, 2, 'the sortable list is its two items, not a third row for the list');
  assert.equal(roleOf('Card A'), 'draggable');
  assert.equal(roleOf('Slot B'), 'dropzone');
  assert.equal(roleOf('Mover'), 'draggable');
  assert.equal(roleOf('Grabber'), 'draggable');
});

test('a plain div, a look-alike class and a not-a-target drop effect are not listed', () => {
  const rows = digestOf(`
    <div>just a box</div>
    <div class="ui-draggable-like droppable-area">Look-alike classes</div>
    <div class="card dragon">Dragon card</div>
    <div aria-dropeffect="none">Not a target</div>`);
  assert.equal(rows.length, 0, JSON.stringify(rows));
});

test('a move cursor is listed once, on the box that sets it, not again on the text inside', () => {
  const rows = digestOf('<div style="cursor:move"><span>Handle</span></div>');
  assert.equal(rows.length, 1, JSON.stringify(rows));
  assert.equal(rows[0]!.role, 'draggable');
});
