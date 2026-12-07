/** addons/assistant/main/electron/digest-datetimes.ts's sbNoteDatetimes, run against jsdom: a relative or short date carries the exact value its datetime attribute holds. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { DATETIMES_FN } from '../main/electron/digest-datetimes.js';
import { digestScriptFor } from '../main/electron/digest-script.js';

function noted(html: string, lines: string[]): { lines: string[]; count: number } {
  const { window } = new JSDOM(`<!doctype html><body>${html}</body>`, { runScripts: 'outside-only' });
  const fn = window.eval(`(${DATETIMES_FN.replace(/^function sbNoteDatetimes/, 'function')})`) as (l: string[]) => [number, string, string][];
  const copy = [...lines];
  // The host writes each note after the words it belongs to; the helper only says which line, which words and which value.
  const found = fn(copy);
  for (const [at, shown, value] of found) copy[at] = copy[at]!.replace(shown, () => `${shown} [datetime ${value}]`);
  return { count: found.length, lines: copy };
}

test('"2 days ago" gets its datetime, so the model can give the year', () => {
  const r = noted('<div>1.95 Latest <relative-time datetime="2026-11-18T17:46:02Z">2 days ago</relative-time></div>', ['Releases', '1.95 Latest 2 days ago', 'Footer']);
  assert.equal(r.count, 1);
  assert.equal(r.lines[1], '1.95 Latest 2 days ago [datetime 2026-11-18T17:46:02Z]');
  assert.deepEqual([r.lines[0], r.lines[2]], ['Releases', 'Footer'], 'other lines are untouched');
});

test('a <time> element is noted too, and each date lands on the line that shows it', () => {
  const html = '<time datetime="2026-01-05">Jan 5</time><time datetime="2025-12-24T10:00:00+01:00">Dec 24</time>';
  const r = noted(html, ['Posted Jan 5', 'Edited Dec 24 by me']);
  assert.equal(r.count, 2);
  assert.equal(r.lines[0], 'Posted Jan 5 [datetime 2026-01-05]');
  assert.equal(r.lines[1], 'Edited Dec 24 [datetime 2025-12-24T10:00:00+01:00] by me');
});

test('text that already has its year, a datetime that is not a date, and a line that is not on the page get no note', () => {
  const r = noted('<time datetime="2026-02-03">Feb 3, 2026</time><time datetime="PT5M">5 minutes</time><time datetime="2026-04-04">Apr 4</time>', ['Feb 3, 2026', '5 minutes', 'unrelated']);
  assert.equal(r.count, 0);
  assert.deepEqual(r.lines, ['Feb 3, 2026', '5 minutes', 'unrelated']);
});

test('the page script the loop injects carries the helper and calls it', () => {
  const script = digestScriptFor();
  assert.ok(script.includes('function sbNoteDatetimes'), 'the helper is in the script');
  assert.ok(script.includes('sbNoteDatetimes(lines)'), 'and the excerpt lines go through it');
  // The embedded regex must still be valid page script: a doubled backslash would match a literal "\d".
  assert.ok(script.includes("/^\\d{4}-\\d{2}-\\d{2}[\\dT:.+\\- Z]*$/i"), 'its regex reaches the page with single backslashes');
});
