/** Source-level guards for main/electron/actuate.ts and main/electron/screenshot-redact.ts that no unit run can observe at runtime. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { buildScanScript } from '../main/electron/redact-scan-script.js';
import { redactionRects } from '../main/electron/screenshot-redact.js';

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

/** The text of every `executeJavaScript(...)` call's arguments, found by matching parentheses so a ';' inside a script string cannot end the scan early. */
function executeJavaScriptArgs(src: string): string[] {
  const calls: string[] = [];
  for (let at = src.indexOf('executeJavaScript('); at !== -1; at = src.indexOf('executeJavaScript(', at + 1)) {
    const open = at + 'executeJavaScript'.length;
    let depth = 0;
    let end = -1;
    for (let i = open; i < src.length; i++) {
      if (src[i] === '(') depth++;
      else if (src[i] === ')' && --depth === 0) {
        end = i;
        break;
      }
    }
    assert.notEqual(end, -1, 'an unbalanced executeJavaScript call');
    calls.push(src.slice(open + 1, end));
  }
  return calls;
}

/** The acting code is split across main/electron/actuate.ts and its siblings; the guards read all of them. */
const actuateSources = (): string =>
  readdirSync(new URL('../main/electron/', import.meta.url))
    .filter((f) => /^(actuate(-.+)?|actuation-windows)\.ts$/.test(f))
    .map((f) => read(`main/electron/${f}`))
    .join('\n');

const runsWithoutGesture = (args: string): boolean => /,\s*false\s*$/.test(args);

test('actuate.ts never reads the session cookies, and every script it runs is without a user gesture', () => {
  const src = actuateSources();
  assert.equal((src.match(/cookies\.get/g) ?? []).length, 0);
  // Every script goes through evalIn (main/electron/frame-eval.ts), the one place that calls executeJavaScript: with a timeout, through a frame.
  assert.deepEqual(executeJavaScriptArgs(src), [], 'actuate.ts calls executeJavaScript directly instead of through evalIn');
  const calls = executeJavaScriptArgs(read('main/electron/frame-eval.ts'));
  assert.ok(calls.length >= 1, `positive control: the call is still there (${calls.length})`);
  assert.deepEqual(calls.filter((c) => !runsWithoutGesture(c)), [], 'a script runs with a gesture');
  const users = (src.match(/\b(evalMain|evalIn|evalForRef)\(/g) ?? []).length;
  assert.ok(users >= 12, `positive control: the scripts still go through it (${users})`);
  assert.ok(/evalMain\(target, `window\.scrollBy/.test(src), 'positive control: the scroll script, whose body holds a ";", is among them');
});

test('screenshot-redact.ts and look.ts run every script through the timed, gesture-free helper', () => {
  for (const file of ['main/electron/screenshot-redact.ts', 'main/electron/look.ts']) {
    assert.deepEqual(executeJavaScriptArgs(read(file)), [], `${file} calls executeJavaScript directly: it never resolves on a page still loading`);
  }
  const users = (read('main/electron/screenshot-redact.ts').match(/\bevalMain\(/g) ?? []).length;
  assert.ok(users >= 3, `positive control: viewport, scan and compositing go through it (${users})`);
  assert.ok(/evalMain\(/.test(read('main/electron/look.ts')), 'positive control');
});

test('the scan script reports the box of every input, textarea and image in the crop, and only those', () => {
  const dom = new JSDOM('<body><input id="a"><img id="b"><textarea></textarea><button>b</button></body>', { runScripts: 'outside-only' });
  const rect = { x: 5, y: 6, width: 30, height: 10, top: 6, left: 5, right: 35, bottom: 16 };
  const win = dom.window as unknown as { Element: { prototype: Element }; eval: (s: string) => string };
  const originals = win.Element.prototype.getBoundingClientRect;
  win.Element.prototype.getBoundingClientRect = function (this: Element) {
    return (this.tagName === 'BUTTON' ? { ...rect, x: 500, y: 500 } : rect) as DOMRect;
  };
  try {
    const out = JSON.parse(win.eval(buildScanScript({ x: 0, y: 0, width: 100, height: 100 }))) as { boxes: unknown[] };
    assert.equal(out.boxes.length, 3, 'input, img and textarea; the button is outside both the selector and the crop');
    assert.deepEqual(out.boxes[0], { x: 5, y: 6, width: 30, height: 10 });
  } finally {
    win.Element.prototype.getBoundingClientRect = originals;
  }
});

test('redactionRects adds the boxes to what the scanner matched', () => {
  const m = { x: 1, y: 1, width: 2, height: 2 };
  const b = { x: 9, y: 9, width: 3, height: 3 };
  assert.deepEqual(redactionRects({ matches: [{ kind: 'email', rects: [m] }], boxes: [b] }), [m, b]);
  assert.deepEqual(redactionRects({ matches: [], boxes: undefined as unknown as [] }), [], 'a page that drops the field costs nothing');
});
