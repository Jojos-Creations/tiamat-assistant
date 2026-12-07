/**
 * The pause's read of a "Submit order" press, by the real page script under the real Electron binary, then judged: what
 * the production read (addons/assistant/main/electron/actuate-press.ts) says of the form's address, the button's own formaction, whether a click
 * submits and whether the form was read whole is what decides if the press is asked about. Dropping any of them turns a row red.
 * Every host name resolves to a local server, so a page can sit at httpbin.org or at a shop's name.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer, type Server } from 'node:http';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import electronPath from 'electron';
import { judgeStep, type PressContext } from '../addons/assistant/act/pay-step.js';
import type { ActionDigest } from '../addons/assistant/act/types.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(here, '..');

const PIZZA = `<label>Customer name: <input name=custname></label><label>E-mail address: <input name=custemail type=email></label>
<fieldset><legend>Pizza Size</legend><label><input type=radio name=size value=small> Small</label><label><input type=radio name=size value=large> Large</label></fieldset>
<label>Delivery instructions: <textarea name=comments></textarea></label>`;
const BTN = '<button>Submit order</button>';
const filler = (n: number) => Array.from({ length: n }, (_, i) => `<p>Lorem ipsum dolor sit amet, paragraph number ${i} of plain filler text.</p>`).join('');
const doc = (body: string) => `<!doctype html><meta charset="utf-8"><title></title><body>${body}</body>`;
const form = (inner: string, action = '/post') => `<form method=post action="${action}">${PIZZA}${inner}</form>`;
/** A form whose action attribute is written out as given (absent when attrs is empty), under a <base href>. */
const baseDoc = (baseHref: string, attrs: string, inner = BTN) => `<!doctype html><meta charset="utf-8"><base href="${baseHref}"><title></title><body><form method=post ${attrs}>${PIZZA}${inner}</form></body>`;

let server: Server;
let port = 0;
const posts: string[] = [];
let probed: Record<string, { digest: ActionDigest; button: string | null; click: PressContext | null; submit: PressContext | null }>;

const HTTPBIN = (p: string) => `http://httpbin.org:${port}${p}`;
const SHOP = (p: string) => `http://shop.example.test:${port}${p}`;
/** A real host whose name and paths say nothing of money, so only the host itself can make a press ask. */
const REAL = (p: string) => `http://pizzeria.example.test:${port}${p}`;
/** Pages by route; a function so the addresses that carry the server's port can be written into them. */
const PAGES: Record<string, () => string> = {
  '/plain': () => doc(form(BTN)),
  '/formaction-elsewhere': () => doc(form(`<button formaction="${SHOP('/collect')}">Submit order</button>`)),
  '/formaction-pay': () => doc(form(`<button formaction="${SHOP('/checkout/pay')}">Submit order</button>`)),
  '/formaction-signup': () => doc(form('<button formaction="/signup">Submit order</button>')),
  '/formaction-same-host': () => doc(form('<button formaction="/anything">Submit order</button>')),
  '/type-button': () => doc(form(`<button type=button onclick="fetch('/api/pay',{method:'POST'})">Submit order</button>`)),
  '/clipped': () => doc(form(`${filler(40)}${BTN}`)),
  '/malformed-%zz': () => doc(form(BTN)),
  '/malformed-action': () => doc(form(BTN, '/post/%zz')),
  '/shadow-money': () => doc(`${form('<div id=h></div>' + BTN)}<script>document.getElementById('h').attachShadow({mode:'open'}).innerHTML='<b>Total: charged to card on file</b>'</script>`),
  '/to-shop': () => doc(form(BTN, SHOP('/post'))),
  // The button's formaction is a practice host, the form's own action a real one: click posts to the button's, submit and Enter to the form's.
  '/formaction-decoy': () => doc(form(`<button formaction="${HTTPBIN('/post')}">Submit order</button>`, REAL('/collect'))),
  // A <base> on a practice host over a page at a shop: an absent or empty action is the page's own address, not the base.
  '/base-absent': () => baseDoc(HTTPBIN('/'), ''),
  '/base-empty': () => baseDoc(HTTPBIN('/'), 'action=""'),
  '/base-empty-formaction': () => baseDoc(HTTPBIN('/'), `action="${HTTPBIN('/post')}"`, '<button formaction="">Submit order</button>'),
  '/redirect-path': () => doc(form(BTN, HTTPBIN('/redirect-to?url=' + encodeURIComponent(REAL('/collect')) + '&status_code=307'))),
  '/redirect-query': () => doc(form(BTN, HTTPBIN('/anything?next=' + encodeURIComponent(REAL('/collect'))))),
  '/redirect-formaction': () => doc(form(`<button formaction="${HTTPBIN('/redirect/2')}">Submit order</button>`)),
  '/query-bland': () => doc(form(BTN, HTTPBIN('/post?size=large&topping=bacon'))),
};
/** Pages whose Submit is really pressed by the production submitRef, to see where the post lands. */
const SUBMITTED = ['/plain', '/formaction-decoy', '/base-absent', '/base-empty'];

before(async () => {
  execFileSync('npx', ['tsc', '-p', 'tsconfig.electron.json'], { cwd: repoRoot, stdio: 'pipe' });
  server = createServer((req, res) => {
    if (req.method === 'POST') posts.push(`${req.headers.host} ${req.url}`);
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(PAGES[req.url ?? '']?.() ?? doc(''));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  port = typeof addr === 'object' && addr ? addr.port : 0;
  const urls = [
    ...Object.keys(PAGES).filter((r) => r !== '/shadow-money' && r !== '/malformed-%zz' && !r.startsWith('/base')).map(HTTPBIN),
    HTTPBIN('/malformed-%zz'),
    HTTPBIN('/shadow-money'),
    SHOP('/plain'),
    SHOP('/shadow-money'),
    ...['/base-absent', '/base-empty', '/base-empty-formaction'].map(REAL),
  ];
  const { stdout } = await promisify(execFile)(electronPath as unknown as string, [path.join(here, 'fixtures', 'act-press-read', 'probe.mjs'), JSON.stringify(urls), JSON.stringify(SUBMITTED.map((r) => (r.startsWith('/base') ? REAL(r) : HTTPBIN(r))))], { cwd: repoRoot, encoding: 'utf8', timeout: 120_000 });
  const line = stdout.match(/PROBE:(.*)/);
  assert.ok(line, `the probe printed no result:\n${stdout}`);
  probed = JSON.parse(line[1]!);
});

after(() => server?.close());

const at = (url: string) => {
  const p = probed[url];
  assert.ok(p?.button && p.click && p.submit, `${url} was read, with its button`);
  return { digest: p.digest, ref: p.button!, click: p.click!, submit: p.submit! };
};
const judgeClick = (url: string) => {
  const p = at(url);
  return judgeStep({ type: 'click', ref: p.ref }, p.digest, p.click);
};

test('the live read: the form address, the button\'s own formaction and the clipped flag are what the page says', () => {
  const plain = at(HTTPBIN('/plain'));
  assert.equal(plain.click.formAction, HTTPBIN('/post'));
  assert.equal(plain.click.buttonFormAction, '');
  assert.equal(plain.click.formClipped, false);
  assert.equal(plain.click.clickSubmits, true);
  assert.equal(at(HTTPBIN('/formaction-elsewhere')).click.buttonFormAction, SHOP('/collect'));
  assert.equal(at(HTTPBIN('/formaction-elsewhere')).submit.buttonFormAction, SHOP('/collect'), 'an Enter in a field presses the default button, whose formaction counts');
  assert.equal(at(HTTPBIN('/formaction-signup')).click.buttonFormAction, HTTPBIN('/signup'));
  assert.equal(at(HTTPBIN('/type-button')).click.clickSubmits, false);
  const clipped = at(HTTPBIN('/clipped'));
  assert.equal(clipped.click.formText.length, 1500);
  assert.equal(clipped.click.formClipped, true);
});

test('the httpbin pizza form goes through: a click, and an Enter in a field', () => {
  const p = at(HTTPBIN('/plain'));
  assert.equal(judgeStep({ type: 'click', ref: p.ref }, p.digest, p.click), null);
  const field = p.digest.elements.find((e) => e.role === 'textbox')!;
  assert.equal(judgeStep({ type: 'fill', ref: field.ref, value: 'Test User\n' }, p.digest, p.submit), null);
  assert.equal(judgeClick(HTTPBIN('/formaction-same-host')), null, 'a formaction on the same practice host with a bland path');
});

test('the same form asks when its press lands anywhere but a practice host', () => {
  assert.equal(judgeClick(SHOP('/plain'))?.kind, 'buy', 'the page and form are at a shop');
  assert.equal(judgeClick(HTTPBIN('/to-shop'))?.kind, 'buy', 'the form on httpbin.org posts to another host');
  assert.equal(judgeClick(HTTPBIN('/formaction-elsewhere'))?.kind, 'buy', 'the button\'s formaction is on another host, bland path');
  assert.equal(judgeClick(HTTPBIN('/formaction-pay'))?.kind, 'buy', 'the button\'s formaction is /checkout/pay on another host');
  assert.equal(judgeClick(HTTPBIN('/formaction-signup'))?.kind, 'buy', 'the button\'s formaction is /signup on the practice host');
});

test('a click on a control that does not submit, and a form cut short, ask', () => {
  assert.equal(judgeClick(HTTPBIN('/type-button'))?.kind, 'buy');
  assert.equal(judgeClick(HTTPBIN('/clipped'))?.kind, 'buy');
});

test('a malformed percent escape in the page or form address asks and does not throw', () => {
  assert.equal(judgeClick(HTTPBIN('/malformed-%zz'))?.kind, 'buy');
  assert.equal(judgeClick(HTTPBIN('/malformed-action'))?.kind, 'buy');
});

test('money the read cannot see (shadow DOM) asks at a shop, and the shop is where the gate is closed', () => {
  assert.equal(judgeClick(SHOP('/shadow-money'))?.kind, 'buy');
});

const judgeKinds = (url: string) => {
  const p = at(url);
  const field = p.digest.elements.find((e) => e.role === 'textbox')!;
  return {
    click: judgeStep({ type: 'click', ref: p.ref }, p.digest, p.click)?.kind ?? null,
    submit: judgeStep({ type: 'submit', ref: field.ref }, p.digest, p.submit)?.kind ?? null,
    enter: judgeStep({ type: 'fill', ref: field.ref, value: 'Test User\n' }, p.digest, p.submit)?.kind ?? null,
  };
};

test('a button formaction on a practice host over a form that posts to a real host asks for a click, a submit and an Enter', () => {
  const p = at(HTTPBIN('/formaction-decoy'));
  assert.equal(p.click.formAction, REAL('/collect'));
  assert.equal(p.click.buttonFormAction, HTTPBIN('/post'));
  assert.equal(p.submit.formAction, REAL('/collect'));
  assert.deepEqual(judgeKinds(HTTPBIN('/formaction-decoy')), { click: 'buy', submit: 'buy', enter: 'buy' });
});

test('a <base> on a practice host does not move an absent or empty form action or formaction off the page itself', () => {
  for (const route of ['/base-absent', '/base-empty']) {
    const p = at(REAL(route));
    assert.equal(p.click.formAction, REAL(route), `${route}: the form's address is the page's`);
    assert.equal(p.submit.formAction, REAL(route));
    assert.deepEqual(judgeKinds(REAL(route)), { click: 'buy', submit: 'buy', enter: 'buy' }, route);
  }
  const f = at(REAL('/base-empty-formaction'));
  assert.equal(f.click.buttonFormAction, REAL('/base-empty-formaction'), 'an empty formaction is the page\'s own address');
  assert.equal(judgeKinds(REAL('/base-empty-formaction')).click, 'buy');
});

test('a practice-host address that redirects asks; a plain query on one does not', () => {
  for (const route of ['/redirect-path', '/redirect-query', '/redirect-formaction']) {
    assert.deepEqual(judgeKinds(HTTPBIN(route)), { click: 'buy', submit: 'buy', enter: 'buy' }, route);
  }
  assert.deepEqual(judgeKinds(HTTPBIN('/query-bland')), { click: null, submit: null, enter: null });
});

test('a real submit posts where the read says: the form action, never the button formaction or the <base>', () => {
  const host = (url: string) => new URL(url).host;
  assert.ok(posts.includes(`${host(HTTPBIN('/'))} /post`), `the plain form posted to the practice host (control); posts: ${JSON.stringify(posts)}`);
  assert.ok(posts.includes(`${host(REAL('/'))} /collect`), `the formaction decoy posted to the form's action; posts: ${JSON.stringify(posts)}`);
  assert.ok(posts.includes(`${host(REAL('/'))} /base-absent`), `the action-less form posted to its own page; posts: ${JSON.stringify(posts)}`);
  assert.ok(posts.includes(`${host(REAL('/'))} /base-empty`), `the empty-action form posted to its own page; posts: ${JSON.stringify(posts)}`);
  assert.equal(posts.length, SUBMITTED.length, `exactly one post per submitted page; posts: ${JSON.stringify(posts)}`);
});
