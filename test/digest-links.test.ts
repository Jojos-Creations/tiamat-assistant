/** The page's full link list: the digest script returns it, the digest keeps it, and the model never receives it. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { digestScriptFor } from '../main/electron/digest-script.js';
import { clampDigest, MAX_DIGEST_ELEMENTS } from '../act/digest.js';
import { clampLinks, MAX_PAGE_LINKS } from '../act/digest-links.js';
import { forModel, startPrivate } from '../main/electron/act-private.js';
import { buildMessagesBody } from '../act/prompt.js';

function scriptOutput(html: string, url = 'https://forum.example.net/t/1'): Record<string, unknown> {
  const { window } = new JSDOM(`<!doctype html><body>${html}</body>`, { url, runScripts: 'outside-only', pretendToBeVisual: true });
  Object.defineProperty(window.HTMLElement.prototype, 'offsetParent', { get() { return this.parentNode; } });
  Object.defineProperty(window.HTMLElement.prototype, 'innerText', { get() { return this.textContent; } });
  (window.Element.prototype as unknown as { checkVisibility: () => boolean }).checkVisibility = () => true;
  window.Element.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, width: 60, height: 20, top: 0, left: 0, right: 60, bottom: 20, toJSON: () => ({}) });
  const raw = window.eval(digestScriptFor()) as unknown;
  return (typeof raw === 'string' ? JSON.parse(raw) : raw) as Record<string, unknown>;
}

test('the digest script returns every web link on the page, past the element cap, resolved and without duplicates', () => {
  const many = Array.from({ length: MAX_DIGEST_ELEMENTS + 50 }, (_, i) => `<a href="/p/${i}">p${i}</a>`).join('');
  const out = scriptOutput(`${many}<a href="/p/0">again</a><a href="mailto:a@b.example">mail</a><a href="javascript:void 0">js</a><map><area href="https://maps.example/x?y=1"></map>`);
  const links = out.links as string[];
  assert.equal(links.length, MAX_DIGEST_ELEMENTS + 51);
  assert.equal(links[0], 'https://forum.example.net/p/0');
  assert.ok(links.includes(`https://forum.example.net/p/${MAX_DIGEST_ELEMENTS + 49}`));
  assert.ok(links.includes('https://maps.example/x?y=1'));
  assert.ok(!links.some((l) => !l.startsWith('https://')), 'only web links');
  assert.ok((out.elements as unknown[]).length <= MAX_DIGEST_ELEMENTS);
});

test('clampLinks keeps web addresses only, each once, up to the cap', () => {
  assert.deepEqual(clampLinks('https://a.example/'), []);
  assert.deepEqual(clampLinks(['https://a.example/', 'https://a.example/', 'file:///x', 7, 'http://b.example/x', `https://c.example/${'x'.repeat(3000)}`]), ['https://a.example/', 'http://b.example/x']);
  assert.equal(clampLinks(Array.from({ length: MAX_PAGE_LINKS + 10 }, (_, i) => `https://a.example/${i}`)).length, MAX_PAGE_LINKS);
});

test('clampDigest carries the links; forModel takes them off before the model, and the request holds none of them', () => {
  const digest = clampDigest(JSON.stringify({ title: 'Thread', excerpt: 'hello', elements: [], links: ['https://only-in-links.example/secret-path'] }), 'https://forum.example.net/t/1');
  assert.deepEqual(digest.links, ['https://only-in-links.example/secret-path']);
  assert.equal(clampDigest(JSON.stringify({ title: 't', excerpt: '', elements: [] }), 'https://x.example/').links, undefined);
  startPrivate('read the thread');
  const seen = forModel(digest);
  assert.deepEqual(seen.links, ['https://only-in-links.example/secret-path']);
  assert.ok(!('links' in seen.digest) && !('links' in seen.read));
  const body = JSON.stringify(buildMessagesBody('claude-haiku-5-5', { goal: 'read the thread', digest: seen.digest, history: [] }));
  assert.ok(!body.includes('only-in-links.example'));
  // Positive control: the same digest with its links left on would not show them either, so the strip is what keeps them out of anything that serialises the digest.
  assert.ok(JSON.stringify(digest).includes('only-in-links.example'));
});
