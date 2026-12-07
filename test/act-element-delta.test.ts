/**
 * A page's element list is sent once and read from the cache after: later turns on the page open with the same bytes
 * and say what changed, newly shown elements first. A hidden element nothing opens is not listed.
 */
import './hostFixture.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildMessagesBody } from '../act/prompt.js';
import { deltaLines, elementDelta, listed, pageBase } from '../act/element-delta.js';
import { startRun } from '../main/electron/act-service.js';
import type { RunDeps } from '../main/electron/act-run-types.js';
import type { ActionDigest, AgentAction, DigestElement } from '../act/types.js';

const el = (i: number, over: Partial<DigestElement> = {}): DigestElement => ({ ref: `e${i}`, role: 'link', name: `Link number ${i}`, visible: true, enabled: true, ...over });
const page = (n: number): DigestElement[] => Array.from({ length: n }, (_, i) => el(i + 1));
type Block = { type: string; text?: string; cache_control?: unknown };
const blocks = (body: Record<string, unknown>) => (body.messages as { content: Block[] }[])[0]!.content;

test('a hidden element is listed only with the control that opens it', () => {
  const kept = listed([el(1), el(2, { visible: false }), el(3, { visible: false, reveal: 'ref e1 ("Menu")' })]);
  assert.deepEqual(kept.map((e) => e.ref), ['e1', 'e3']);
});

test('what an action opened is "shown", a line that differs is "changed", a ref that left is "gone"', () => {
  const base = [el(1, { state: 'collapsed' }), el(2, { visible: false, reveal: 'ref e1 ("Menu")' }), el(3), el(4)];
  const now = [el(1, { state: 'expanded' }), el(2), el(3), el(5), el(6, { visible: false })];
  const d = elementDelta(base, now);
  assert.deepEqual(d.shown.map((e) => e.ref), ['e2', 'e5'], 'a hidden one now visible and a new one; a new hidden one with no opener is not listed');
  assert.deepEqual(d.changed.map((e) => e.ref), ['e1']);
  assert.deepEqual(d.gone, ['e4']);
  // A heading that only moved to another element's line is not a change.
  assert.deepEqual(elementDelta([el(1, { section: 'A' })], [el(1, { section: 'B' })]), { shown: [], changed: [], gone: [] });
});

test('the next turn on a page opens with the same bytes, marked for the cache, and lists what was newly shown before the rest', () => {
  const base = [el(1, { name: 'Products', state: 'collapsed' }), ...page(40).slice(1)];
  const now = [el(1, { name: 'Products', state: 'expanded' }), ...page(40).slice(1), el(41, { name: 'Pricing' }), el(42, { name: 'Docs' })];
  const first = blocks(buildMessagesBody('claude-haiku-5-5', { goal: 'g', digest: { url: 'u', title: 't', excerpt: 'x', elements: base }, history: [] }));
  const second = blocks(buildMessagesBody('claude-haiku-5-5', { goal: 'g', digest: { url: 'u', title: 't', excerpt: 'x', elements: now }, history: [{ type: 'click', ref: 'e1' }], base }));
  assert.deepEqual(second[0], first[0], 'the opening block is byte for byte the first turn\'s');
  assert.deepEqual(first[0]!.cache_control, { type: 'ephemeral' });
  assert.match(first[1]!.text!, /The element list at the top is the page as it is now\./);
  const text = second[1]!.text!;
  const shownAt = text.indexOf('Newly shown');
  assert.ok(shownAt > 0 && shownAt < text.indexOf('Changed (each line as it is now)'), 'newly shown comes first');
  assert.match(text, /Newly shown[^\n]*\n- ref=e41 link "Pricing"\n- ref=e42 link "Docs"\nChanged[^\n]*\n- ref=e1 link "Products" expanded\nEvery other element/);
  assert.ok(!text.includes('ref=e7 '), 'an unchanged element is not sent again');
  assert.ok(text.length < first[0]!.text!.length / 2, 'the second turn\'s own text is a fraction of the list');
});

test('a page with nothing changed says so in one line', () => {
  assert.deepEqual(deltaLines(page(3), page(3)), ['No element has changed since the list at the top was made.']);
});

test('the base is kept on the same page while little changed, and replaced on another page, a big change, or a list too long to send whole', () => {
  const prev = { url: 'https://a.example/', elements: page(40) };
  assert.equal(pageBase(prev, 'https://a.example/', [...page(40), el(41)]), prev);
  assert.notEqual(pageBase(prev, 'https://a.example/other', page(40)), prev);
  assert.notEqual(pageBase(prev, 'https://a.example/', page(80).slice(40)), prev, 'every element is new');
  const huge = { url: 'https://a.example/', elements: Array.from({ length: 400 }, (_, i) => el(i + 1, { name: 'n'.repeat(90) })) };
  assert.notEqual(pageBase(huge, 'https://a.example/', [...huge.elements]), huge, 'a list that was cut to fit cannot stand for the page');
  assert.equal(pageBase(undefined, 'u', prev.elements).elements, prev.elements);
});

test('a run hands each turn the base of the page it is on: the first list while the page stays, a new one after it moves', async () => {
  const pages: ActionDigest[] = [
    { url: 'https://a.example/', title: 'A', excerpt: 'x', elements: page(30) },
    { url: 'https://a.example/', title: 'A', excerpt: 'x', elements: [...page(30), el(31)] },
    { url: 'https://b.example/', title: 'B', excerpt: 'x', elements: page(10) },
  ];
  let turn = 0;
  const bases: (DigestElement[] | undefined)[] = [];
  const deps: RunDeps = {
    openTarget: () => ({ webContents: {} as unknown as import('electron').WebContents, shared: false }),
    navigate: async () => {},
    buildDigest: async () => pages[Math.min(turn, 2)]!,
    proposeAction: async (_g, _d, _h, opts) => {
      bases.push(opts?.base);
      turn += 1;
      return (turn < 3 ? { type: 'click', ref: `e${turn}` } : { type: 'done', value: 'ok' }) satisfies AgentAction;
    },
    executeAction: async () => {},
    destroy: () => {},
  };
  assert.equal(await startRun('g', pages[0]!.url, () => {}, deps), 'done');
  assert.deepEqual(bases[0], pages[0]!.elements);
  assert.deepEqual(bases[1], pages[0]!.elements, 'the second turn is described against the first list');
  assert.deepEqual(bases[2], pages[2]!.elements, 'a new page starts a new list');
});
