/** addons/assistant/main/electron/digest-item-numbers.ts's sbNumberItems, run against jsdom: repeated list items come back with their place, which the host writes as [#n]. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { NUMBER_ITEMS_FN } from '../main/electron/digest-item-numbers.js';
import { buildMessagesBody } from '../act/prompt.js';

/** The page's text a line at a time, as the digest script reads it; jsdom has no innerText, so each text node is a line, and `[hidden]` is drawn nowhere. */
function lines(html: string): { lines: string[]; marked: number } {
  const dom = new JSDOM(`<!doctype html><body>${html}</body>`, { runScripts: 'outside-only' });
  const { window } = dom;
  const text = (el: Element): string => {
    if (el.closest('[hidden]')) return '';
    const out: string[] = [];
    const walk = (n: Node): void => {
      if (n.nodeType === 3) out.push(n.nodeValue ?? '');
      else if (n.nodeType === 1 && !(n as Element).hasAttribute('hidden')) n.childNodes.forEach(walk);
    };
    el.childNodes.forEach(walk);
    return out.map((t) => t.trim()).filter(Boolean).join('\n');
  };
  Object.defineProperty(window.HTMLElement.prototype, 'innerText', { get() { return text(this as Element); } });
  const body = window.document.body;
  const all = (body as unknown as { innerText: string }).innerText.split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const number = window.eval(`(${NUMBER_ITEMS_FN.replace(/^function sbNumberItems/, 'function')})`) as (l: string[], r: Element, visible: (el: Element) => string) => [number, number][];
  const marks = number(all, body, (el) => text(el));
  // The host writes each mark in front of its line; the helper only says where and which number.
  return { lines: all.map((l, i) => { const m = marks.find(([at]) => at === i); return m ? `[#${m[1]}] ${l}` : l; }), marked: marks.length };
}

const quote = (n: number, hidden = false): string =>
  `<div class="quote"${hidden ? ' hidden' : ''}><span class="text">“Quote number ${n} is long enough to be a quote.”</span><small class="author">Author ${n}</small><div class="tags"><a class="tag" href="#">life</a><a class="tag" href="#">love</a><a class="tag" href="#">joy</a><a class="tag" href="#">x</a></div></div>`;

test('twenty quotes in one container are numbered 1 to 20, and nothing else on the page is', () => {
  const html = `<header><a>Quotes to Scrape</a><a>Login</a></header><div class="container"><h1>Quotes</h1>${Array.from({ length: 20 }, (_, i) => quote(i + 1)).join('')}</div><footer><p>Footer words that are long enough</p></footer>`;
  const r = lines(html);
  assert.equal(r.marked, 20);
  const numbered = r.lines.filter((l) => l.startsWith('[#'));
  assert.equal(numbered.length, 20);
  assert.equal(numbered[14], '[#15] “Quote number 15 is long enough to be a quote.”');
  assert.equal(r.lines[r.lines.indexOf(numbered[14]!) + 1], 'Author 15', 'the author line under it is the 15th quote\'s');
  assert.ok(r.lines.includes('Quotes to Scrape') && r.lines.includes('Quotes'), 'the rest of the text is as it was');
  assert.ok(!r.lines.some((l) => /^\[#\d+\] (life|love|joy|Author)/.test(l)), 'tags and signatures are not items');
});

test('items that are not drawn are not counted, so the numbers are the places on the page', () => {
  const html = `<div>${[1, 2, 3, 4, 5, 6].map((n) => quote(n, n === 2)).join('')}</div>`;
  const r = lines(html);
  assert.deepEqual(r.lines.filter((l) => l.startsWith('[#')).map((l) => l.slice(0, 5)), ['[#1] ', '[#2] ', '[#3] ', '[#4] ', '[#5] ']);
  assert.ok(r.lines.some((l) => l.startsWith('[#2] ') && l.includes('number 3')), 'the third quote is the second one drawn');
});

test('a menu, a short list, a form and a list of three are not numbered', () => {
  for (const html of [
    '<ul><li>Home</li><li>About us</li><li>Contact</li><li>Help</li><li>More</li></ul>',
    `<nav>${Array.from({ length: 6 }, (_, i) => `<div class="m">A menu entry that is long enough ${i}</div>`).join('')}</nav>`,
    `<ul>${Array.from({ length: 3 }, (_, i) => `<li>A long enough list item number ${i}</li>`).join('')}</ul>`,
    `<form>${Array.from({ length: 6 }, (_, i) => `<div class="f">A form row that is long enough ${i}</div>`).join('')}</form>`,
    `<article>${Array.from({ length: 6 }, (_, i) => `<p>A paragraph of text that is long enough ${i}</p>`).join('')}</article>`,
  ]) {
    const r = lines(html);
    assert.equal(r.marked, 0, html);
    assert.ok(!r.lines.some((l) => l.startsWith('[#')), html);
  }
});

test('the longest list is numbered when layout blocks of one class sit around it; two lists are numbered apart', () => {
  const cards = (n: number, tag: string) => Array.from({ length: n }, (_, i) => `<div class="${tag}">${tag} card ${i + 1} with its description text</div>`).join('');
  const html = `<div class="layout"><section class="col"><div>${cards(12, 'product')}</div></section><section class="col">Side words that are long enough</section><section class="col">More side words that are long</section><section class="col">Even more words long enough here</section></div><div class="results">${cards(5, 'result')}</div>`;
  const r = lines(html);
  assert.equal(r.marked, 17);
  assert.ok(r.lines.includes('[#12] product card 12 with its description text'));
  assert.ok(r.lines.includes('[#5] result card 5 with its description text'));
  assert.ok(!r.lines.some((l) => l.startsWith('[#1] Side')), 'the wrapper sections are not the list');
});

test('table rows and list items with a class are numbered; a repeated first line numbers each one in turn', () => {
  const rows = Array.from({ length: 5 }, () => '<li class="r">Same title on every row of the list</li>').join('');
  const r = lines(`<ul>${rows}</ul>`);
  assert.deepEqual(r.lines.map((l) => l.slice(0, 5)), ['[#1] ', '[#2] ', '[#3] ', '[#4] ', '[#5] ']);
});

test('the system prompt explains the marker', () => {
  const body = buildMessagesBody('claude-haiku-5-5', { goal: 'g', digest: { url: 'https://a.example/', title: 't', excerpt: 'e', elements: [] }, history: [] }) as { system: { text: string }[] };
  assert.match(body.system[0]!.text, /\[#15\]/);
  assert.match(body.system[0]!.text, /the 15th item is the one marked \[#15\]/);
});

test('the system prompt keeps facts to the right page and gives a full date with its year', () => {
  const body = buildMessagesBody('claude-haiku-5-5', { goal: 'g', digest: { url: 'https://a.example/', title: 't', excerpt: 'e', elements: [] }, history: [] }) as { system: { text: string }[] };
  const text = body.system[0]!.text;
  assert.match(text, /Never from an error or "not found" page/);
  assert.match(text, /a trending, recommended or related carousel, a promo, an ad/);
  assert.match(text, /give it with its year/);
  assert.match(text, /never the day and month alone/);
});
