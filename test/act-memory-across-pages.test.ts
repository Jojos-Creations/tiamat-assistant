/**
 * Memory across pages: the prompt tells a multi-page goal to pin each page's findings with a running total, the history
 * keeps a pin's note long enough to hold that tally, and the loop refuses a third trip between the same two pages.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_PINS_PER_RUN } from '../act/action-limits.js';
import { applyInRun } from '../act/apply-in-run.js';
import { PING_PONG_PAGES, pingPongPair } from '../act/ping-pong.js';
import { buildMessagesBody } from '../act/prompt.js';
import type { ActionDigest, AgentAction } from '../act/types.js';

const A = 'https://books.toscrape.com/catalogue/category/books/mystery_3/index.html';
const B = 'https://books.toscrape.com/catalogue/category/books/mystery_3/page-2.html';
const C = 'https://books.toscrape.com/catalogue/category/books/mystery_3/page-3.html';

const at = (url: string): ActionDigest => ({ url, title: 'Mystery', excerpt: 'Books.', elements: [{ ref: 'e1', role: 'link', name: 'next', visible: true, enabled: true }] });
const nav = (url: string): AgentAction => ({ type: 'navigate', value: url });

function texts(history: AgentAction[]): { system: string; user: string } {
  const body = buildMessagesBody('claude-haiku-5-5', { goal: 'g', digest: at(A), history }) as {
    system: { text: string }[];
    messages: { content: { text: string }[] }[];
  };
  return { system: body.system[0]!.text, user: body.messages[0]!.content.map((c) => c.text).join('\n') };
}

test('the system prompt tells a multi-page goal to pin each page with a running total and not to revisit a pinned page', () => {
  const { system } = texts([]);
  assert.match(system, /spans several pages \(count, total, every page, compare, most or least\)/);
  assert.match(system, /before you leave each page, pin it/);
  assert.match(system, /running total/);
  assert.match(system, /A pin in the actions list is a page already read: use its note, do not go back to that page/);
  assert.match(system, /Never say a page did not load/);
});

test('a pin keeps a long tally in the history, where another action is still cut at 200 characters', () => {
  const tally = `page 7: ${'Einstein quote; '.repeat(20)}`.slice(0, 340) + ' running total 14';
  const { user } = texts([{ type: 'pin', value: tally }, { type: 'fill', ref: 'e1', value: 'x'.repeat(300) }]);
  assert.ok(tally.length > 200 && tally.length < 400);
  assert.ok(user.includes(JSON.stringify(tally)), 'the whole tally, to its last words, is in the history');
  assert.ok(!user.includes('x'.repeat(250)), 'a fill value is still cut at 200');
  const over = texts([{ type: 'pin', value: 'y'.repeat(600) }]).user;
  assert.ok(!over.includes('y'.repeat(450)), 'and a pin has a limit too');
});

test('a run may pin every page of a ten-page listing', () => {
  assert.ok(MAX_PINS_PER_RUN >= 10);
});

test('pingPongPair: A, B, A, B on the trail and A as the destination is a loop; shorter, broken or other trails are not', () => {
  assert.equal(PING_PONG_PAGES, 4);
  assert.deepEqual(pingPongPair([A, B, A, B], A), [A, B]);
  assert.deepEqual(pingPongPair([C, A, B, A, B], A), [A, B], 'anything before the alternation does not matter');
  assert.equal(pingPongPair([A, B, A], B), null, 'one and a half cycles is not yet two');
  assert.equal(pingPongPair([A, B, A, B], C), null, 'a page not yet seen is always allowed');
  assert.equal(pingPongPair([A, B, C, B], A), null);
  assert.equal(pingPongPair([A, B, A, C], A), null);
  assert.equal(pingPongPair([A, A, A, A], A), null, 'one page is not between two');
  assert.deepEqual(pingPongPair([A, B, A, B], `${A}#top`), [A, B], 'a fragment is the same page');
  assert.equal(pingPongPair([A, B, A, B], A.replace('/index.html', '/')), null, 'a different path is a different page');
});

test('with A, B, A, B behind it, going back to A is refused, with the loop guard reason; another page is not', () => {
  const history: AgentAction[] = [];
  const turn = (page: string, action: AgentAction) => {
    const r = applyInRun(action, at(page), history.at(-1) ?? null, undefined, history);
    history.push(action);
    return r;
  };
  turn(A, nav(B));
  turn(B, nav(A));
  turn(A, nav(B));
  const refused = turn(B, nav(A));
  assert.equal(refused.ok, false);
  assert.match(refused.reason, /loop guard/);
  assert.ok(refused.reason.includes(A) && refused.reason.includes(B));
  assert.match(refused.reason, /pinned/);
  // Still on B: the same refusal each time, and a page it has not read is allowed.
  assert.equal(turn(B, nav(A)).ok, false);
  assert.equal(turn(B, nav(C)).ok, true);
  assert.equal(turn(C, nav(A)).ok, true, 'A, B then C: the alternation is over');
});

test('a clicked move between the pages counts on the trail, and only a navigate back is refused', () => {
  const history: AgentAction[] = [];
  const turn = (page: string, action: AgentAction) => {
    const r = applyInRun(action, at(page), history.at(-1) ?? null, undefined, history);
    history.push(action);
    return r;
  };
  turn(A, { type: 'click', ref: 'e1' });
  turn(B, nav(A));
  turn(A, { type: 'click', ref: 'e1' });
  assert.equal(turn(B, nav(A)).ok, false, 'A, B, A, B by clicks and navigates alike');
  assert.equal(turn(B, { type: 'scroll', value: 'down' }).ok, true, 'only a navigate to the first page is refused');
});

test('two runs do not share a trail', () => {
  const one: AgentAction[] = [];
  for (const [p, a] of [[A, nav(B)], [B, nav(A)], [A, nav(B)]] as const) {
    applyInRun(a, at(p), null, undefined, one);
    one.push(a);
  }
  const other: AgentAction[] = [];
  assert.equal(applyInRun(nav(A), at(B), null, undefined, other).ok, true);
});
