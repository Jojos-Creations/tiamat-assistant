/** mergeFrames: the page's digest with its frames' controls and text added, and the count of controls left out. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_DIGEST_ELEMENTS } from '../act/digest.js';
import { cutForFrames, MAX_FRAME_ELEMENTS, mergeFrames } from '../act/frame-merge.js';
import type { ActionDigest, DigestElement } from '../act/types.js';

const el = (ref: string, keep?: number): DigestElement => ({ ref, role: 'button', name: `Go ${ref}`, visible: true, enabled: true, ...(keep === undefined ? {} : { keep }) });
const run = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => el(`e${prefix}${i + 1}`));
const page = (elements: DigestElement[], extra: Partial<ActionDigest> = {}): ActionDigest => ({ url: 'https://a.example/', title: 'T', excerpt: 'Page text', elements, ...extra });

test('with no frames the page is returned as it was, and says nothing about omitted controls it did not have', () => {
  const out = mergeFrames(page([el('e1', 3)]), []);
  assert.deepEqual(out.elements, [el('e1')], 'keep is stripped');
  assert.equal('omittedElements' in out, false);
});

test("the page's own count, the frame's own count and frame controls past the frame cap add up, each once", () => {
  const top = page(run('', 10), { omittedElements: 5 });
  const frameA = page(run('a', MAX_FRAME_ELEMENTS - 10), { omittedElements: 7 });
  const frameB = page(run('b', 25), { omittedElements: 2 });
  const out = mergeFrames(top, [{ host: 'a.example', digest: frameA, keepText: true }, { host: 'b.example', digest: frameB, keepText: true }, { host: 'down.example', digest: null, keepText: true }]);
  // 50 from A fit, 10 of B's 25 fit, 15 are past the cap: 5 + 0 (page not cut) + 15 + 7 + 2.
  assert.equal(out.elements.length, 10 + MAX_FRAME_ELEMENTS);
  assert.equal(out.omittedElements, 5 + 15 + 7 + 2);
  assert.equal(out.elements.filter((e) => e.frame === 'b.example').length, 10);
  assert.ok(out.excerpt.includes('[text in frame'), 'positive control: the frames were read');
});

test("a ref the page already listed is not counted as left out when a frame repeats it", () => {
  const out = mergeFrames(page([el('e1'), el('e2')]), [{ host: 'same.example', digest: page([el('e1'), el('e3')]), keepText: true }]);
  assert.deepEqual(out.elements.map((e) => e.ref), ['e1', 'e2', 'e3']);
  assert.equal('omittedElements' in out, false);
});

test("the page's controls cut to make room for a frame's are counted, the least wanted ones going first", () => {
  const top = page([...run('', MAX_DIGEST_ELEMENTS - 1).map((e, i) => ({ ...e, keep: i === 0 ? 9 : 0 })), el('eLast', 0)], { omittedElements: 4 });
  assert.equal(top.elements.length, MAX_DIGEST_ELEMENTS);
  const out = mergeFrames(top, [{ host: 'f.example', digest: page(run('f', 3)), keepText: true }]);
  assert.equal(out.elements.length, MAX_DIGEST_ELEMENTS, 'the list stays at the cap');
  assert.equal(out.omittedElements, 4 + 3, 'the 3 page controls cut for the frame are counted with the 4 the script left out');
  assert.equal(out.elements.some((e) => e.ref === 'e1'), false, 'the highest keep goes first');
  assert.equal(out.elements.some((e) => e.ref === 'eLast'), false, 'a tie goes to the later one');
  assert.equal(out.elements.filter((e) => 'keep' in e).length, 0);
  assert.deepEqual(cutForFrames(run('', 3), 5), run('', 3), 'control: nothing is cut when there is room');
});
