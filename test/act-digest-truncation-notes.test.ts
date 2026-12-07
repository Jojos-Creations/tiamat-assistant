/**
 * A digest that is cut says so: a frame's text that does not fit ends with a continues marker (and a frame that is most of
 * the page gets room for its cards), and controls past the cap are counted in the message the model reads.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clampDigest, EXCERPT_CHARS, MAX_DIGEST_ELEMENTS } from '../act/digest.js';
import { FRAME_TEXT_CONTINUES, withFrameText } from '../act/frame-text.js';
import { buildMessagesBody } from '../act/prompt.js';

const cards = (n: number) => Array.from({ length: n }, (_, i) => `Card ${i + 1}: ${['Green', 'Hawksbill', 'Leatherback', 'Loggerhead', 'Olive Ridley', 'Flatback', 'Kemp'][i % 7]} sea turtle ${i + 1} - an endangered reptile of the warm oceans`).join('\n');
const userText = (body: Record<string, unknown>) => (body.messages as { content: { type: string; text?: string }[] }[])[0]!.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
const el = (n: number) => ({ ref: `e${n}`, role: 'button', name: `Go ${n}`, visible: true, enabled: true });

test('a frame of 14 cards that is most of the page shows every card, or ends with the continues marker', () => {
  const frame = cards(14);
  assert.ok(frame.length > 500, 'positive control: the old 500-character share could not hold the fixture');
  const out = withFrameText('Turtles', 'cards.example', frame);
  const shown = Array.from({ length: 14 }, (_, i) => `Card ${i + 1}:`).filter((n) => out.includes(n)).length;
  assert.ok(shown === 14 || out.includes(FRAME_TEXT_CONTINUES.trim()), `${shown} of 14 shown with no marker: ${out.slice(-200)}`);
  assert.equal(shown, 14, 'a frame that is most of the page gets room for all of its cards');
  assert.ok(out.endsWith(']') && out.length <= EXCERPT_CHARS);
});

test('a frame text that still does not fit ends with the continues marker inside the bracket', () => {
  const out = withFrameText('Turtles', 'cards.example', cards(200));
  assert.ok(out.endsWith(`${FRAME_TEXT_CONTINUES}]`), out.slice(-120));
  assert.ok(out.length <= EXCERPT_CHARS);
});

test('a frame beside a page that has plenty of its own text keeps the small share, still marked when cut', () => {
  const page = 'The page has its own long text. '.repeat(40);
  const out = withFrameText(page, 'ads.example', cards(14));
  assert.ok(out.endsWith(`${FRAME_TEXT_CONTINUES}]`));
  assert.ok(out.length < page.length + 600, 'the frame added about 500 characters, not a screenful');
  assert.equal(withFrameText(page, 'ads.example', 'short note'), `${page} [text in frame ads.example: short note]`, 'text that fits is added whole, with no marker');
});

test('250 controls are clamped to the cap, and the message to the model says how many were not listed', () => {
  const digest = clampDigest({ title: 'Big', excerpt: 'x', elements: Array.from({ length: 250 }, (_, i) => el(i + 1)) }, 'https://a.example/');
  assert.equal(digest.elements.length, MAX_DIGEST_ELEMENTS);
  assert.equal(digest.omittedElements, 250 - MAX_DIGEST_ELEMENTS);
  const text = userText(buildMessagesBody('claude-sonnet-5-5', { goal: 'g', digest, history: [] }));
  assert.ok(text.includes(`(${250 - MAX_DIGEST_ELEMENTS} more controls not listed)`), text.slice(-300));
});

test("the script's own count of controls its window left out is added, and a page with every control listed says nothing", () => {
  const some = clampDigest({ elements: [el(1), el(2)], omitted: 37 }, 'https://a.example/');
  assert.equal(some.omittedElements, 37);
  const all = clampDigest({ elements: [el(1), el(2)], omitted: 0 }, 'https://a.example/');
  assert.equal('omittedElements' in all, false);
  assert.equal(clampDigest({ elements: [el(1)], omitted: 'lots' }, 'https://a.example/').omittedElements, undefined, 'a page cannot put words there');
  const text = userText(buildMessagesBody('claude-sonnet-5-5', { goal: 'g', digest: all, history: [] }));
  assert.doesNotMatch(text, /not listed\)/);
  assert.match(userText(buildMessagesBody('claude-sonnet-5-5', { goal: 'g', digest: { ...some, omittedElements: 1 }, history: [] })), /\(1 more control not listed\)/);
});
