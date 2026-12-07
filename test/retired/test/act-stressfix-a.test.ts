/**
 * Stress-test fix PR A, under the real Electron binary (hidden windows only), like test/act-bench-misreads.test.ts:
 *
 *  1. `submit` clicks the form's own default submit button, so the page's click handler runs; `requestSubmit` only for a
 *     form with no submit button.
 *  2. In a layer about cookies a control is offered as the closer only when it says close or decline outright, in any of
 *     its labels; an accept is never offered whatever its class, and a layer with no such control is only reported as covering.
 *  3. The submit guard judges the button that is clicked, and an Enter is judged by the browser's own default button.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { buildElectron, removeBuild, runProbe } from './support/electron-probe.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.join(here, 'fixtures', 'act-stressfix-a');
const repoRoot = path.join(here, '..');
let build: string | undefined;
let server: Server;
let out: string;

const line = <T>(label: string): T => {
  const m = out.match(new RegExp(`^${label}:(.*)$`, 'm'));
  assert.ok(m, `no ${label} line in probe output:\n${out}`);
  return JSON.parse(m![1]!) as T;
};

type Case = { err: string | null; remark: string | null; layerShown: boolean; target: number; accept: number; cookie: string };

before(async () => {
  build = buildElectron(repoRoot, 'stressfix-a');
  server = createServer((req, res) => {
    try {
      const file = path.basename((req.url ?? '/').split('?')[0]!);
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(readFileSync(path.join(fixturesDir, file)));
    } catch {
      res.writeHead(404);
      res.end('not found');
    }
  });
  const port = await new Promise<number>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port));
  });
  out = await runProbe(path.join(fixturesDir, 'probe.mjs'), [`http://127.0.0.1:${port}`], { cwd: repoRoot, build, timeoutMs: 200_000 });
  // The probe must have reached its last case: a probe that died early prints fewer lines, and a missing line fails its test, never passes it.
  assert.ok(/^ENTER_enter-hidden-delete-first:/m.test(out), `the probe ran to its last case:\n${out.slice(-1500)}`);
});

after(() => {
  removeBuild(build);
  server?.closeAllConnections();
  server?.close();
});

// 1. submit.
test('submit clicks the form\'s own submit button: its click handler runs and the page does not reload with ?q=', () => {
  const r = line<{ err: string | null; out: string; search: string; button: number }>('SUBMIT_HANDLER');
  assert.equal(r.err, null);
  assert.equal(r.button, 1, 'the button\'s click handler ran once');
  assert.equal(r.out, 'Name:Ada Lovelace');
  assert.equal(r.search, '', 'the page was not reloaded by a plain form submission');
});

test('submit clicks the form\'s default (first submit) button, not a plain button before it', () => {
  const r = line<{ err: string | null; out: string }>('SUBMIT_SECOND');
  assert.equal(r.err, null);
  assert.equal(r.out, 'default:Ada Lovelace');
});

test('a form with no submit button is still submitted (requestSubmit, so its submit event fires)', () => {
  const r = line<{ err: string | null; out: string }>('SUBMIT_NOBUTTON');
  assert.equal(r.err, null);
  assert.equal(r.out, 'submitted:Ada');
});

test('a submit button that posts elsewhere (formaction) is not clicked: the form is submitted by itself, to the address the guards judged', () => {
  const r = line<{ err: string | null; path: string; search: string }>('SUBMIT_FORMACTION');
  assert.equal(r.err, null);
  assert.equal(r.path, '/form-button-formaction.html', 'the form\'s own action, never the button\'s formaction');
  assert.equal(r.search, '?q=Ada');
});

// 2. Controls in consent layers.
const covered = (r: Case): void => {
  assert.match(r.err ?? '', /is covered by/);
  assert.doesNotMatch(r.err ?? '', /close control is ref/, 'no control is offered as the closer');
  assert.equal(r.layerShown, true, 'nothing is hidden');
  assert.equal(r.target, 0);
  assert.equal(r.accept, 0, 'the accept was never clicked');
  assert.equal(r.cookie, '');
};
const consent = (name: string): Case => line<Case>(`CONSENT_${name}`);

test('an accept is never offered as the closer, whatever its class or wording: cc-dismiss on "Got it!", "Sounds good", "Fine by me", Polish, Russian and Turkish accepts', () => {
  for (const name of ['cc-dismiss', 'cc-close-accept', 'sounds-good', 'fine-by-me', 'zgadzam', 'prinyat', 'kabul']) {
    try {
      covered(consent(name));
    } catch (err) {
      throw new Error(`${name}: ${(err as Error).message}`);
    }
  }
});

test('real cookieconsent markup (aria-label "dismiss cookie message" over the text "Got it!") is not offered as a closer', () => {
  covered(consent('cc-real'));
});

const cases = JSON.parse(readFileSync(path.join(fixturesDir, 'consent-cases.json'), 'utf8')) as { accepts: string[]; closers: string[] };

test('a control is offered only when every label it carries is a way out: cookieconsent v3 accepts in ten unlisted languages, "Close" over "同意する" and "Accept all, do not reject me" are not offered, not clicked, set no cookie', () => {
  assert.equal(cases.accepts.length, 15, 'the ten languages, the masked close, the two accept-all strings, the icon-only and the x accepts');
  for (const name of cases.accepts) {
    const r = consent(name);
    try {
      covered(r);
    } catch (err) {
      throw new Error(`${name}: ${(err as Error).message}`);
    }
  }
});

test('the genuine closers are still offered, with nothing clicked: Close, ×, Reject all, No thanks, Rechazar todo, Alle ablehnen, Tout refuser, Odrzuć wszystkie, Закрыть, Reddet, Cerrar, Schließen, Fermer, Zamknij, Kapat, an icon-only aria-label Close', () => {
  assert.equal(cases.closers.length, 16);
  for (const name of [...cases.closers, 'decline-with-accept', 'x-close', 'es-reject', 'ru-close']) {
    const r = consent(name);
    assert.match(r.err ?? '', /its close control is ref e\d+/, name);
    assert.equal(r.layerShown, true, name);
    assert.equal(r.accept, 0, name);
    assert.equal(r.target, 0, name);
    assert.equal(r.cookie, '', name);
  }
});

test('a cookie layer with only an accept, a password field, a captcha frame or a challenge phrase, a modal that is not about cookies and a login overlay are only reported as covering', () => {
  for (const label of ['BANNER_ACCEPT_ONLY', 'BANNER_ACCEPT_SETTINGS', 'BANNER_PASSWORD', 'BANNER_CAPTCHA', 'BANNER_CHALLENGE', 'MODAL_NOT_CONSENT', 'OVERLAY_LOGIN']) {
    const r = line<Case>(label);
    try {
      covered(r);
    } catch (err) {
      throw new Error(`${label}: ${(err as Error).message}`);
    }
    assert.equal(r.remark, null, label);
  }
});

test('a banner that has a reject control: the reject is offered as the closer and nothing is clicked', () => {
  const r = line<Case>('BANNER_WITH_REJECT');
  assert.match(r.err ?? '', /covered by .*its close control is ref e\d+ \("Reject all"\)/);
  assert.equal(r.layerShown, true);
  assert.equal(r.accept, 0);
  assert.equal(r.target, 0);
  assert.equal(r.cookie, '');
});

// The submit guard judges the button the submit clicks.
type Guard = { judgedButton: string; verdictKind: string | null; err: string | null; b2: number; out: string | null; search: string };

test('a hidden first submit ("Save draft") does not hide the visible "Delete account" from the guard: the judged button is the clicked one', () => {
  const r = line<Guard>('GUARD_submit-hidden-first');
  assert.equal(r.err, null);
  assert.equal(r.judgedButton, 'Delete account', 'the guard judged the button that is clicked, not the hidden one');
  assert.equal(r.verdictKind, 'delete', 'so the delete is paused');
  // The click handler does not stop the post, so the page reloads and its counter resets: the button's own name=op value=delete in the address is the proof.
  assert.match(r.search, /op=delete/, 'and "Delete account" is the button that was clicked');
});

test('a first image input ("Search") is the button the guard judges and the click presses, not the later "Delete account"', () => {
  const r = line<Guard>('GUARD_submit-image-first');
  assert.equal(r.err, null);
  assert.equal(r.judgedButton, 'Search', 'the guard judged the image button');
  assert.equal(r.b2, 0, 'and "Delete account" was not clicked');
  assert.match(r.search, /img\.x=/, 'the image button is what submitted the form');
});

type Enter = { held: string; asked: Array<{ kind: string; control: string }>; judgedButton: string; search: string };

test('a fill that ends in Enter, run through the pause with the real press reader, asks when the browser\'s default button is a hidden first "Delete account" or "Place order"', () => {
  const del = line<Enter>('ENTER_enter-hidden-delete-first');
  assert.equal(del.judgedButton, 'Delete account');
  assert.equal(del.held, 'end', 'the run does not press it');
  assert.deepEqual(del.asked.map((a) => a.kind), ['delete']);
  assert.match(del.search, /op=delete/, 'control: with no pause the browser really presses the hidden first button, so the pause had to look at it');
  const order = line<Enter>('ENTER_enter-hidden-order-first');
  assert.equal(order.judgedButton, 'Place order');
  assert.equal(order.held, 'end');
  assert.equal(order.asked.length, 1);
  assert.match(order.search, /op=buy/);
});
