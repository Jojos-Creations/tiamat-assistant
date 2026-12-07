import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildMessagesBody } from '../act/prompt.js';
import { pageText, turnBase } from '../act/page-text.js';
import { applyInRun, MAX_SAME_CLICKS, MAX_SCROLLS_IN_A_ROW } from '../act/apply-in-run.js';
import type { ActionDigest, AgentAction, DigestElement } from '../act/types.js';

const el = (n: number, over: Partial<DigestElement> = {}): DigestElement => ({ ref: `e${n}`, role: 'link', name: `Link ${n}`, visible: true, enabled: true, ...over });
const page = (over: Partial<ActionDigest> = {}): ActionDigest => ({ url: 'https://a.example/', title: 'A page', excerpt: 'Words of the page.', outline: ['One', 'Two'], elements: [el(1), el(2), el(3)], ...over });
const blocks = (body: Record<string, unknown>): { text: string; cache_control?: unknown }[] => (body.messages as { content: { text: string }[] }[])[0]!.content;

test('a later turn on the same page repeats the page text in the opening block and does not send it again', () => {
  const first = page();
  const now = page({ elements: [el(1, { state: 'expanded' }), el(2), el(3), el(4)] });
  const a = blocks(buildMessagesBody('claude-haiku-5-5', { goal: 'g', digest: first, history: [] }));
  const b = blocks(buildMessagesBody('claude-haiku-5-5', { goal: 'g', digest: now, history: [{ type: 'click', ref: 'e1' }], base: first.elements, baseText: pageText(first) }));
  assert.deepEqual(b[0], a[0], 'the opening block is the same bytes, so it is read from the cache');
  assert.match(a[0]!.text, /Title: A page\nExcerpt: Words of the page\.\nOutline/);
  for (const turn of [a, b]) {
    assert.doesNotMatch(turn[1]!.text, /Words of the page/);
    assert.match(turn[1]!.text, /Title, excerpt and outline: as at the top\./);
  }
});

test('page text that changed since the opening block is sent as it is now', () => {
  const first = page();
  const now = page({ excerpt: 'Other words, after a scroll.' });
  const b = blocks(buildMessagesBody('claude-haiku-5-5', { goal: 'g', digest: now, history: [{ type: 'scroll', value: 'down' }], base: first.elements, baseText: pageText(first) }));
  assert.match(b[0]!.text, /Words of the page\./);
  assert.match(b[1]!.text, /The page text has changed since the top was written\. Now:\nTitle: A page\nExcerpt: Other words, after a scroll\./);
});

test('a base sent without its text falls back to the current page, never to a block the server cannot rebuild', () => {
  const first = page();
  const b = blocks(buildMessagesBody('claude-haiku-5-5', { goal: 'g', digest: page({ excerpt: 'New.' }), history: [], base: first.elements }));
  assert.match(b[0]!.text, /Excerpt: New\./);
});

test('the text read with a base stays with it until the base is replaced', () => {
  const first = page();
  const kept = turnBase(undefined, first);
  assert.equal(turnBase(kept, page({ excerpt: 'Scrolled.' })), kept);
  const moved = turnBase(kept, page({ url: 'https://a.example/next', excerpt: 'Next page.' }));
  assert.equal(moved.text.excerpt, 'Next page.');
});

test('a run is refused a scroll after three in a row, and a fourth click on one ref that got it nowhere', () => {
  const d = page();
  const scrolls: AgentAction[] = Array.from({ length: MAX_SCROLLS_IN_A_ROW }, (_, i) => ({ type: 'scroll', value: i % 2 ? 'up' : 'down' }));
  assert.equal(applyInRun({ type: 'scroll', value: 'down' }, d, null, undefined, scrolls.slice(1)).ok, true);
  assert.match(applyInRun({ type: 'scroll', value: 'down' }, d, null, undefined, scrolls).reason, /scrolls in a row/);
  assert.equal(applyInRun({ type: 'scroll', value: 'down' }, d, null, undefined, [...scrolls, { type: 'click', ref: 'e1' }]).ok, true);

  const run: AgentAction[] = [];
  const click = (ref: string, on: ActionDigest = d) => {
    const r = applyInRun({ type: 'click', ref }, on, null, undefined, run);
    run.push({ type: 'click', ref }, { type: 'scroll', value: 'up' });
    return r;
  };
  for (let i = 0; i < MAX_SAME_CLICKS; i++) assert.equal(click('e2').ok, true);
  assert.match(click('e2').reason, /clicked 3 times on this page/);
  assert.equal(click('e3').ok, true, 'another control is still free');
  assert.equal(click('e2', page({ title: 'Page 2' })).ok, true, 'the same ref on a page that moved is a new click');
  assert.equal(applyInRun({ type: 'click', ref: 'e2' }, d, null, undefined, []).ok, true, 'another run starts from nothing');
  assert.equal(click('e9').ok, false, 'the ordinary checks still run');
});
