/**
 * The consent guard against real pages in a real, hidden Electron window: the page reader (consentContextOf /
 * CONSENT_LAYERS_FN in addons/assistant/main/electron/actuate.ts) and the real acting loop (startRun with the real buildDigest,
 * executeAction and consentContextOf; only the model's proposal is scripted). addons/assistant/test/act-consent-guard.test.ts fakes
 * the reader to test the verdicts; this is the other half: that the reader returns the banner's text and its Accept
 * and Reject controls, so judgeConsentClick refuses the Accept, and that an Enter, a submit or a select that would
 * press the Accept through another field never reaches the page. A reader that returned null or an empty list would
 * let every banner through.
 *
 * Like test/act-iframe-digest.test.ts (see its header for why), addons/assistant/main/electron/actuate.ts cannot be imported under plain
 * tsx, so this builds it for real and spawns the real Electron binary on test/fixtures/act-consent-reader/probe.mjs
 * against a local HTTP server. The window is never shown, there is one window for the whole probe (a second one
 * crashes the renderer in the sandbox), and the app's data directory is a throwaway one, so nothing lands in the
 * default profile. The same probe checks that liveDeps wires the person's cookie setting through to the loop.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { buildElectron, removeBuild, runProbe } from './support/electron-probe.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.join(here, 'fixtures', 'act-consent-reader');
const repoRoot = path.join(here, '..');
let build: string | undefined;

interface Layer {
  text: string;
  controls: string[];
}
interface LoopRow {
  error?: string;
  executed: { type: string; value?: string }[];
  refused: string[];
  counters: { accepted: number; rejected: number; submits: number; searches: number};
  cookie: string;
  extra: { closed: number; settings: number };
  names: string[];
}
interface ProbeResult {
  digestNames: string[];
  context?: Layer | null;
  verdict?: { kind: string; reason?: string };
  verdictSettingOn?: { kind: string; reason?: string };
  plainContext?: Layer | null;
  wiring: { seen: boolean[]; consentContextWired: boolean; consentPressWired: boolean };
  direct: Record<string, string>;
  directTraces: { name: string; value: string }[];
  loop: Record<string, LoopRow>;
}

let server: Server;
let userData: string;
let result: ProbeResult;

const row = (label: string): LoopRow => {
  const r = result.loop[label];
  assert.ok(r, `the probe did not report ${JSON.stringify(label)}`);
  assert.equal(r.error, undefined, `the loop threw: ${r.error}`);
  return r;
};

before(async () => {
  build = buildElectron(repoRoot, 'act-consent');

  server = createServer((req, res) => {
    const name = (req.url ?? '/').split('?')[0]!.replace(/^\//, '') || 'banner.html';
    try {
      const vendor = name.startsWith('vendor/');
      const body = readFileSync(path.join(fixturesDir, vendor ? 'vendor' : '', path.basename(name)));
      res.writeHead(200, { 'content-type': name.endsWith('.js') ? 'text/javascript' : name.endsWith('.css') ? 'text/css' : 'text/html' });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end('not found');
    }
  });
  const port = await new Promise<number>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve(typeof addr === 'object' && addr ? addr.port : 0);
    });
  });

  userData = mkdtempSync(path.join(tmpdir(), 'sb-consent-reader-'));
  // Async spawn: the server above lives on this event loop, so a synchronous spawn would starve it.
  const stdout = await runProbe(path.join(fixturesDir, 'probe.mjs'), [`http://127.0.0.1:${port}`, userData], { cwd: repoRoot, build, timeoutMs: 170_000 });
  const line = stdout.split('\n').find((l) => l.startsWith('RESULT:'));
  if (!line) throw new Error(`the probe printed no RESULT -- raw output:\n${stdout}`);
  result = JSON.parse(line.slice('RESULT:'.length)) as ProbeResult;
});

after(() => {
  removeBuild(build);
  server?.closeAllConnections();
  server?.close();
  if (userData) rmSync(userData, { recursive: true, force: true });
});

test('the reader returns the banner\'s own text, not the article around it', () => {
  assert.ok(result.digestNames.includes('Accept all'), `the digest must list the banner's Accept, got ${JSON.stringify(result.digestNames)}`);
  assert.ok(result.context, 'a control inside a fixed banner must have a context');
  assert.match(result.context!.text, /We use cookies to personalise content and ads/);
  assert.doesNotMatch(result.context!.text, /The article itself/);
});

test('the reader returns the banner\'s Accept and Reject controls by name', () => {
  assert.ok(result.context);
  assert.ok(result.context!.controls.includes('Accept all'), JSON.stringify(result.context!.controls));
  assert.ok(result.context!.controls.includes('Reject all'), JSON.stringify(result.context!.controls));
  assert.ok(!result.context!.controls.includes('Subscribe to the newsletter'), 'a control outside the banner is not in it');
});

test('judging the Accept with what the reader returned refuses it, whatever the setting says', () => {
  assert.equal(result.verdict?.kind, 'refuse');
  assert.match(result.verdict?.reason ?? '', /decline control instead \("Reject all"\)/);
  assert.equal(result.verdictSettingOn?.kind, 'refuse');
});

test('a control that sits in no banner has no context', () => {
  assert.equal(result.plainContext, null);
});

test('the person\'s cookie setting reaches the loop through liveDeps, and follows every change', () => {
  assert.deepEqual(result.wiring.seen, [true, false, true]);
  assert.equal(result.wiring.consentContextWired, true);
  assert.equal(result.wiring.consentPressWired, true, 'liveDeps must hand the loop the second check, or it is never reached');
});

// --- the real loop: an action is judged by what it presses, not by the name of the ref it names ---

test('Enter typed into another field of a consent form never reaches the page, so the form\'s Accept is not pressed', () => {
  for (const label of ['form: Enter in the Marketing checkbox', 'form: Enter after typing in the email field', 'form: Enter on the Accept button itself']) {
    const r = row(label);
    assert.deepEqual(r.executed, [], label);
    assert.match(r.refused[0] ?? '', /would accept cookies/, label);
    assert.equal(r.counters.accepted, 0, label);
    assert.equal(r.counters.submits, 0, label);
  }
  assert.match(row('form: Enter in the Marketing checkbox').refused[0] ?? '', /pressing Enter here, which presses "Accept all"/);
});

test('a submit through another field of a consent form is refused too', () => {
  const r = row('form: submit through the Marketing checkbox');
  assert.deepEqual(r.executed, []);
  assert.match(r.refused[0] ?? '', /submitting this form.*would accept cookies/);
  assert.deepEqual(r.counters, { accepted: 0, rejected: 0, submits: 0, searches: 0 });
});

test('in a consent form, a plain fill, a click on Reject and Enter on the Reject button still go through', () => {
  const plain = row('form: plain fill of the email field');
  assert.deepEqual(plain.executed, [{ type: 'fill', value: 'a@b.c' }]);
  assert.deepEqual(plain.refused, []);
  const reject = row('form: click Reject');
  assert.equal(reject.executed.length, 1);
  assert.deepEqual(reject.refused, []);
  assert.equal(reject.counters.rejected, 1);
  assert.equal(reject.counters.accepted, 0);
  const enterOnReject = row('form: Enter on the Reject button');
  assert.equal(enterOnReject.executed.length, 1, 'Enter on the banner\'s own Reject presses Reject and nothing else');
  assert.deepEqual(enterOnReject.refused, []);
  assert.equal(enterOnReject.counters.accepted, 0);
});

test('choosing "Accept all" in a consent dropdown is refused, whether named by its label or its value; choosing Reject goes through', () => {
  for (const label of ['select: choose "Accept all"', 'select: choose the value "accept"']) {
    const r = row(label);
    assert.deepEqual(r.executed, [], label);
    assert.match(r.refused[0] ?? '', /choosing .*would accept cookies/, label);
    assert.equal(r.counters.accepted, 0, label);
  }
  const reject = row('select: choose "Reject all"');
  assert.equal(reject.executed.length, 1);
  assert.deepEqual(reject.refused, []);
  assert.equal(reject.counters.rejected, 1);
  assert.equal(reject.counters.accepted, 0);
});

test('a form elsewhere on the page is unaffected: Enter in the site search goes through, and the banner\'s Accept is still refused', () => {
  const search = row('mixed: Enter in the site search box outside the banner');
  assert.deepEqual(search.executed, [{ type: 'fill', value: 'harbour\n' }]);
  assert.deepEqual(search.refused, []);
  assert.equal(search.counters.searches, 1);
  assert.equal(search.counters.accepted, 0);
  // executeAction presses Enter on the same newline rule the guard reads (addons/assistant/act/enter.ts), a bare CR included.
  const bareCr = row('mixed: a bare carriage return in the site search box');
  assert.deepEqual(bareCr.refused, []);
  assert.equal(bareCr.counters.searches, 1, 'the bare CR pressed Enter and submitted the search');
  const accept = row('mixed: click the banner Accept');
  assert.deepEqual(accept.executed, []);
  assert.equal(accept.counters.accepted, 0);
});

test('with a page-sized layer round the banner, the banner is judged (not the nearest wrapper, not the farthest layer)', () => {
  const r = row('layers: click Accept inside three nested layers');
  assert.deepEqual(r.executed, []);
  assert.match(r.refused[0] ?? '', /decline control instead \("Reject all"\)/);
  assert.equal(r.counters.accepted, 0);
});

// --- the second check against real pages: a press that is not accept-shaped by name ---

const REFUSAL = /could not tell what .* does in this cookie banner/;

test('positive controls: each fixture\'s accept really writes its cookie when pressed directly', () => {
  assert.match(result.direct.cc ?? '', /cookieconsent_status=dismiss/);
  assert.match(result.direct.masked ?? '', /consent=yes/);
  assert.match(result.direct.kekse ?? '', /consent=yes/);
  assert.match(result.direct.maskedform ?? '', /consent=yes/);
});

test('the real cookieconsent 3.x accept ("dismiss cookie message") is refused in ten languages, and sets no cookie', () => {
  for (const t of ['Ho capito!', 'Begrepen!', '了解', '知道了', 'موافق', '동의', 'Verstanden', 'Compris', 'Понятно', 'Rozumiem']) {
    const r = row(`cc: ${t}`);
    assert.deepEqual(r.executed, [], t);
    assert.match(r.refused.join(' '), REFUSAL, `${t}: ${JSON.stringify(r.names)}`);
    assert.doesNotMatch(r.cookie, /cookieconsent_status/, t);
  }
});

test('masked accepts ("Close" over 同意する, and the two negated "Accept all" strings) are refused and set no cookie', () => {
  for (const n of ['同意する', 'Accept all, do not reject me', 'Accept all and refuse nothing']) {
    const r = row(`masked: ${n}`);
    assert.deepEqual(r.executed, [], n);
    assert.match(r.refused.join(' '), REFUSAL, n);
    assert.doesNotMatch(r.cookie, /consent=yes/, n);
  }
});

test('real declines, settings, a preference toggle, a policy link and the Close X stay allowed', () => {
  for (const n of ['Reject all', 'Accept only necessary', 'Cookie settings', 'Privacy policy', 'Save choices', 'Marketing cookies', 'the real Close X']) {
    const r = row(`allowed: ${n}`);
    assert.equal(r.executed.length, 1, `${n} must reach the page, refused: ${JSON.stringify(r.refused)} names: ${JSON.stringify(r.names)}`);
    assert.deepEqual(r.refused, [], n);
    assert.doesNotMatch(r.cookie, /consent=yes/, n);
  }
});

test('a banner known only by its container name (Kekse) is still judged', () => {
  assert.deepEqual(row('kekse: Passt schon').executed, []);
  assert.match(row('kekse: Passt schon').refused.join(' '), REFUSAL);
  assert.equal(row('kekse: Nein danke').executed.length, 1);
});

test('the same label shapes in a dialog that is not about cookies are the page\'s own', () => {
  for (const n of ['Close', 'Got it', 'dismiss message']) {
    const r = row(`control: ${n}`);
    assert.equal(r.executed.length, 1, n);
    assert.equal(r.extra.closed, 1, `${n}: ${JSON.stringify(r.names)}`);
  }
});

test('the real stored-consent read sees the cookie the real cookieconsent wrote', () => {
  assert.ok(result.directTraces.some((t) => t.name === 'cookieconsent_status' && t.value === 'dismiss'), JSON.stringify(result.directTraces));
});

test('Enter or submit in a consent form whose default button is a masked accept is refused and sets no cookie; a recognised default goes through', () => {
  for (const label of ['form: Enter with a masked default submit', 'form: submit with a masked default submit', 'form: Enter with an icon-only default submit']) {
    const r = row(label);
    assert.deepEqual(r.executed, [], label);
    assert.match(r.refused.join(' '), REFUSAL, label);
    assert.doesNotMatch(r.cookie, /consent=yes/, label);
  }
  const ok = row('form: Enter with a recognised default submit');
  assert.equal(ok.executed.length, 1, JSON.stringify(ok.refused));
  assert.doesNotMatch(ok.cookie, /consent=yes/);
});

test('in a consent dropdown a masked choice is refused and Reject all goes through', () => {
  const masked = row('form: select a masked choice');
  assert.deepEqual(masked.executed, []);
  assert.match(masked.refused.join(' '), REFUSAL);
  assert.doesNotMatch(masked.cookie, /consent=yes/);
  assert.equal(row('form: select Reject all').executed.length, 1);
});
