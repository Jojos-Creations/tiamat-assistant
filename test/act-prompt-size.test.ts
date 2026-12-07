/**
 * What one Assistant turn costs on a long page: the element lines stay within their budget, losing long fields first
 * and hidden elements before visible ones, and the fixed part of the request is marked for Anthropic's cache.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildMessagesBody, elementLines, MAX_ELEMENT_LINES_CHARS } from '../act/prompt.js';
import type { ActionDigest, DigestElement } from '../act/types.js';
import { costNano } from '../server/allowance/src/prices.js';

const size = (lines: string[]) => lines.reduce((n, l) => n + l.length + 1, 0);

function el(i: number, over: Partial<DigestElement> = {}): DigestElement {
  return { ref: `e${i}`, role: 'link', name: `Link number ${i}`, visible: true, enabled: true, ...over };
}

const userText = (body: Record<string, unknown>) => (body.messages as { content: { type: string; text?: string }[] }[])[0]!.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n');

test('a short list is sent whole, with no note and nothing cut', () => {
  const elements = [el(1), el(2, { visible: false, reveal: 'ref e1 ("Menu")' }), el(3, { enabled: false, value: 'x'.repeat(400) })];
  const lines = elementLines(elements);
  assert.equal(lines.length, 3);
  assert.equal(lines[0], '- ref=e1 link "Link number 1"');
  assert.equal(lines[1], '- ref=e2 link "Link number 2" hidden (opened by ref=e1 ("Menu"))');
  assert.ok(lines[2]!.includes(`value="${'x'.repeat(400)}"`) && lines[2]!.endsWith(' disabled'));
});

test('a page of 600 long controls stays within the budget, keeps the visible ones and says how many it left out', () => {
  const long = 'A very long accessible name that a news site gives every story card on its front page '.repeat(3);
  const elements: DigestElement[] = [];
  for (let i = 1; i <= 600; i++) {
    elements.push(el(i, { name: long, visible: i <= 60, section: `Section ${Math.ceil(i / 20)}`, row: 'cell | '.repeat(30) }));
  }
  // Positive control: the same list sent whole is far over the budget, so the budget is what this test exercises.
  assert.ok(size(elementLines(elements, Number.MAX_SAFE_INTEGER)) > 4 * MAX_ELEMENT_LINES_CHARS);

  const lines = elementLines(elements);
  assert.ok(size(lines) <= MAX_ELEMENT_LINES_CHARS + 200, `sent ${size(lines)} characters`);
  const note = lines.at(-1)!;
  const listed = lines.filter((l) => l.startsWith('- ref=')).length;
  assert.match(note, new RegExp(`^  \\[${600 - listed} more elements not listed`));
  // Every visible control fits once hidden ones are gone, so none of them was dropped.
  for (let i = 1; i <= 60; i++) assert.ok(lines.some((l) => l.startsWith(`- ref=e${i} `)), `visible e${i} was dropped`);
  // Long fields were cut before anything was dropped.
  assert.ok(lines.every((l) => l.length < 400));
});

test('with only visible controls over the budget, the last ones go first', () => {
  const elements: DigestElement[] = [];
  for (let i = 1; i <= 400; i++) elements.push(el(i, { name: 'n'.repeat(90) }));
  const lines = elementLines(elements);
  assert.ok(size(lines) <= MAX_ELEMENT_LINES_CHARS + 200);
  assert.ok(lines[0]!.startsWith('- ref=e1 '));
  assert.ok(!lines.some((l) => l.startsWith('- ref=e400 ')));
});

test('the system prompt and the tool are marked for the cache, the same for every page', () => {
  const digest: ActionDigest = { url: 'https://example.com/', title: 't', excerpt: 'x', elements: [el(1)] };
  const body = buildMessagesBody('claude-haiku-5-5', { goal: 'g', digest, history: [] });
  const system = body.system as { type: string; text: string; cache_control?: unknown }[];
  assert.equal(system.length, 1);
  assert.deepEqual(system[0]!.cache_control, { type: 'ephemeral' });
  assert.match(system[0]!.text, /^You control a web browser/);
  // The cached prefix must not depend on the page: two different pages send the same system block.
  const other = buildMessagesBody('claude-haiku-5-5', { goal: 'h', digest: { ...digest, url: 'https://other.example/' }, history: [] });
  assert.deepEqual(other.system, body.system);
  assert.deepEqual(other.tools, body.tools);
});

test('an earlier action\'s long value is shortened in the history', () => {
  const digest: ActionDigest = { url: 'https://example.com/', title: 't', excerpt: 'x', elements: [el(1)] };
  const body = buildMessagesBody('claude-haiku-5-5', { goal: 'g', digest, history: [{ type: 'fill', ref: 'e1', value: 'y'.repeat(3000) }] });
  const line = userText(body).split('\n').find((l) => l.startsWith('1. fill'))!;
  assert.ok(line.length < 260, `history line is ${line.length} characters`);
});

test('cache writes cost 1.25x the input price and cache reads 0.1x', () => {
  // Haiku 5.5: 100 nanodollars per input token, 500 per output token.
  assert.equal(costNano('claude-haiku-5-5', 1000, 100), 150_000);
  assert.equal(costNano('claude-haiku-5-5', 1000, 100, 2000, 0), 150_000 + 250_000);
  assert.equal(costNano('claude-haiku-5-5', 1000, 100, 0, 2000), 150_000 + 20_000);
});
