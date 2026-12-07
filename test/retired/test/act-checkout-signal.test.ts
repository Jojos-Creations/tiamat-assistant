/**
 * The checkout backstop's page signals, read by the real page script under the real Electron binary: a card field by its
 * autofill token or its name, a payment frame, a plain page, and a search form beside a card field. Each page is served from
 * its own address and read through the same probe as act-control-name.test.ts.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { buildElectron, removeBuild, runProbe } from './support/electron-probe.js';
import { judgeStep, type PressContext } from '../addons/assistant/act/pay-step.js';
import type { ActionDigest } from '../addons/assistant/act/types.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(here, '..');
let build: string | undefined;

const page = (body: string) => `<!doctype html><meta charset="utf-8"><title>Review</title><body>${body}</body>`;
const FORM = (field: string) => `<form action="/go"><input aria-label="${field}"><button>Continue</button></form>`;
const PAGES: Record<string, string> = {
  '/auto': page(`<form action="/go"><input aria-label="Card field" autocomplete="cc-number"><button>Continue</button></form>`),
  '/name': page(`<form action="/go"><input name="card_number" aria-label="Card entry"><button>Continue</button></form>`),
  '/frame': page(`<iframe src="https://js.stripe.com/v3/"></iframe>${FORM('Note field')}`),
  '/plain': page(FORM('Note field')),
  '/search': page(`<input autocomplete="cc-number" aria-label="Elsewhere card"><form role="search" action="/s"><input aria-label="Query field"><button>Find</button></form>`),
};

let server: Server;
let base: string;
const probes: Record<string, { digest: ActionDigest; contexts: Record<string, PressContext>; clicks: Record<string, PressContext> }> = {};

async function probe(route: string) {
  const stdout = await runProbe(path.join(here, 'fixtures', 'act-control-name', 'probe.mjs'), [`${base}${route}`, '[]', '[]'], { cwd: repoRoot, build, timeoutMs: 120_000 });
  const line = stdout.match(/PROBE:(.*)/);
  assert.ok(line, `the probe printed no result for ${route}:\n${stdout}`);
  return JSON.parse(line[1]!) as (typeof probes)[string];
}

before(async () => {
  build = buildElectron(repoRoot, 'act-checkout');
  server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(PAGES[req.url ?? ''] ?? page(''));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  for (const route of Object.keys(PAGES)) probes[route] = await probe(route);
});

after(() => {
  server?.close();
  removeBuild(build);
});

/** The button a field's form holds, and what a click on it reads from the live page. */
function formOf(route: string, field: string) {
  const { digest, clicks, contexts } = probes[route]!;
  const at = digest.elements.findIndex((e) => e.name === field);
  assert.ok(at >= 0, `${field} is on ${route}`);
  const button = digest.elements[at + 1]!;
  return { digest, field: digest.elements[at]!, button, click: clicks[button.ref]!, submit: contexts[field]! };
}

test('a card field by its autofill token marks the page a checkout, and its Continue submits', () => {
  const f = formOf('/auto', 'Card field');
  assert.equal(f.submit.checkout, 'card');
  assert.equal(f.click.clickSubmits, true);
  assert.equal(f.submit.formSubmits, true);
  assert.deepEqual(judgeStep({ type: 'click', ref: f.button.ref }, f.digest, f.click), { kind: 'pay', control: 'Continue', host: new URL(f.digest.url).host, by: 'page' });
});

test('a card field by its name marks the page a checkout', () => {
  assert.equal(formOf('/name', 'Card entry').submit.checkout, 'card');
});

test('a payment frame marks the page a checkout', () => {
  assert.equal(formOf('/frame', 'Note field').submit.checkout, 'frame');
});

test('a plain page is no checkout, and its Continue is not asked', () => {
  const f = formOf('/plain', 'Note field');
  assert.equal(f.submit.checkout, '');
  assert.equal(f.click.clickSubmits, true, 'control: the Continue does submit, so only the signal keeps it unasked');
  assert.equal(judgeStep({ type: 'click', ref: f.button.ref }, f.digest, f.click), null);
});

test('a search form beside a card field is not a checkout press', () => {
  const f = formOf('/search', 'Query field');
  assert.equal(f.submit.checkout, 'card', 'control: the card field is on the page');
  assert.equal(f.submit.formSubmits, false);
  assert.equal(f.click.clickSubmits, false);
});
