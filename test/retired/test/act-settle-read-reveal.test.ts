/**
 * Acting-loop page handling: reading the page only after an action settles,
 * reading a section by heading, fields that appear late or sit behind a collapsed section, a select whose change needs a
 * submit, a black capture, and a banner that shares a fixed shell with the click's target.
 *
 * Runs the real, compiled executeAction / buildDigest under the real Electron binary (hidden windows only) against the
 * fixtures in test/fixtures/act-settle-read-reveal. Like test/act-bench-misreads.test.ts it cannot import addons/assistant/main/electron/actuate.ts
 * under plain tsx.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { buildElectron, removeBuild, runProbe } from './support/electron-probe.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.join(here, 'fixtures', 'act-settle-read-reveal');
const repoRoot = path.join(here, '..');
let build: string | undefined;

let server: Server;
let out: string;

const line = <T>(label: string): T => {
  const m = out.match(new RegExp(`^${label}:(.*)$`, 'm'));
  assert.ok(m, `no ${label} line in probe output:\n${out}`);
  return JSON.parse(m![1]!) as T;
};

type Attempt = { ok: true; value?: string } | { ok: false; err: string };

before(async () => {
  build = buildElectron(repoRoot, 'act-settle');
  server = createServer((req, res) => {
    const file = (req.url ?? '/').split('?')[0]!.split('#')[0]!;
    // The page a form or script navigates to answers slowly, like a real server.
    setTimeout(() => {
      try {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(readFileSync(path.join(fixturesDir, file)));
      } catch {
        res.writeHead(404);
        res.end('not found');
      }
    }, file === '/after.html' ? 700 : 0);
  });
  const port = await new Promise<number>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port));
  });
  const probe = path.join(fixturesDir, 'probe.mjs');
  assert.ok(existsSync(probe), 'the probe script exists, so Electron is never launched on a missing file');
  const stdout = await runProbe(probe, [`http://127.0.0.1:${port}`], { cwd: repoRoot, build, timeoutMs: 150_000 });
  out = stdout;
});

after(() => {
  removeBuild(build);
  server?.closeAllConnections();
  server?.close();
});

// 1. The page is read only after the action has settled.
test('a click whose script navigates a beat later: the next read is of the page it went to, fully loaded', () => {
  const r = line<{ url: string; loading: boolean; title: string; attempts: number }>('LATENAV');
  assert.match(r.url, /\/after\.html$/);
  assert.equal(r.title, 'Next page');
  assert.equal(r.loading, false);
});

test('a click that attaches a field a moment later: the next digest lists the field', () => {
  const r = line<{ names: string[] }>('LATEFIELD');
  assert.ok(r.names.includes('textbox:Query:V'), r.names.join(' | '));
});

test('a fill value ending in a newline presses Enter, and the next read is of the page the form went to', () => {
  const r = line<{ url: string; title: string }>('ENTER');
  assert.match(r.url, /\/after\.html\?q=sourdough$/);
  assert.equal(r.title, 'Next page');
});

// 2. Read a section by heading.
test("the digest lists the page's headings, so the model can name one to read", () => {
  const r = line<{ outline: string[] }>('READ');
  assert.deepEqual(r.outline, ['fetch()', 'Parameters', 'keepalive', 'signal', 'Return value']);
});

test('read returns the text under a heading, up to the next heading of the same or a higher level', () => {
  const r = line<{ excerptHasAnswer: boolean; sec: Attempt; top: Attempt }>('READ');
  assert.equal(r.excerptHasAnswer, false, 'the answer is below the excerpt, which is why the model has to ask for it');
  assert.ok(r.sec.ok && /limit for the body size of keepalive requests is 64 KiB/.test(r.sec.value ?? ''), JSON.stringify(r.sec));
  assert.ok(r.sec.ok && !/An AbortSignal/.test(r.sec.value ?? ''), 'it stops at the next heading');
  assert.ok(r.top.ok && /keepalive option/.test(r.top.value ?? '') && /An AbortSignal/.test(r.top.value ?? ''), 'a higher heading includes its sub-sections');
});

test('read of a heading the page does not have lists the headings it does have', () => {
  const r = line<{ miss: Attempt }>('READ');
  assert.ok(!r.miss.ok && /no heading matches "No such heading".*"keepalive"/.test(r.miss.err), JSON.stringify(r.miss));
});

// 3. A field drawn at the top of the screen but last in a long document.
test('a text field in a fixed layer at the end of a long page is listed, though it is far past the first 200 controls', () => {
  const r = line<{ count: number; box: { visible: boolean } | null }>('OVERLAYINPUT');
  assert.ok(r.count <= 200);
  assert.ok(r.box && r.box.visible, 'the search box is in the digest and visible');
});

// 6. A search box behind a collapsed section.
test('a hidden search box names the control that opens it, which is listed too, and clicking it shows the box', () => {
  const r = line<{ hiddenBox: { visible: boolean; reveal?: string } | undefined; opener: string | null; openerListed: boolean; boxAfter: { visible: boolean } | null }>('REVEAL');
  assert.ok(r.hiddenBox && !r.hiddenBox.visible);
  assert.match(r.hiddenBox!.reveal ?? '', /^ref e\d+ \("Main"\)$/);
  assert.equal(r.openerListed, true);
  assert.equal(r.boxAfter?.visible, true);
});

// 4. A select.
test('select takes the option\'s visible text (what the digest shows), not only its value code', () => {
  const r = line<{ chosen: string }>('SELECT');
  assert.equal(r.chosen, '-submitted_date');
});

test('select of an option the list does not have lists the options', () => {
  const r = line<{ bad: Attempt }>('SELECT');
  assert.ok(!r.bad.ok && /no option matches "Relevance".*"Announcement date \(newest first\)"/.test(r.bad.err), JSON.stringify(r.bad));
});

test('a select in a form whose page did not react says the form may need submitting, and names the submit button', () => {
  const r = line<{ note: Attempt; submitRef: string | null; sorted: { url: string } | null }>('SELECT');
  assert.ok(r.note.ok && /did not react.*only applied when the form is submitted: click ref e\d+ \("Go"\)/.test(r.note.value ?? ''), JSON.stringify(r.note));
  assert.ok(r.submitRef);
  assert.match(r.sorted?.url ?? '', /order=-submitted_date/, 'clicking the named button submits the chosen sort');
});

test('a select whose page reacts to the change gets no remark', () => {
  const r = line<{ note: Attempt; title: string }>('SELECTLISTENER');
  assert.equal(r.title, 'sorted b');
  assert.deepEqual(r.note, { ok: true });
});

// 9. The read runs where the page's own script cannot reach it, and the reply is still bounded in the main process.
test('read on a page that replaces JSON.stringify is not changed by it, and its reply stays bounded', () => {
  const r = line<{ hostile: Attempt; length: number }>('HOSTILEREAD');
  assert.ok(r.hostile.ok, JSON.stringify(r.hostile).slice(0, 300));
  assert.ok(r.length <= 3000 + 120 + 100, `the note is ${r.length} characters`);
  assert.match((r.hostile as { value: string }).value, /^Section "Hostile section" of the page: Hostile section Some honest text\./);
});

test('read of a section with a huge heading names it in at most 120 characters', () => {
  const r = line<{ ok: boolean; length: number }>('BIGHEADING');
  assert.ok(r.ok);
  assert.ok(r.length <= 3000 + 120 + 100, `the note is ${r.length} characters`);
});

test('select of an option with a 20,000-character text keeps the remark short, and so does the list of options in the no-match error', () => {
  const r = line<{ pickOk: boolean; pickLength: number; missLength: number; missErr: string }>('BIGOPTION');
  assert.ok(r.pickOk);
  assert.ok(r.pickLength <= 700, `the note is ${r.pickLength} characters`);
  assert.ok(r.missLength > 0 && r.missLength <= 1500, `the error is ${r.missLength} characters`);
  assert.match(r.missErr, /^select: no option matches "Nothing like it"; the options are: "Small"/);
});

// 8. A banner sharing a fixed shell with the target.
test('an absolute z-index:auto banner in the same fixed shell as the target covers it', () => {
  const r = line<{ r: Attempt; title: string }>('COVERAUTO');
  assert.ok(!r.r.ok && /covered by "Weekly deals"/.test(r.r.err), JSON.stringify(r.r));
  assert.equal(r.title, 'shell auto', 'nothing was clicked');
});

test('a relative banner with a positive z-index in the same fixed shell as the target covers it', () => {
  const r = line<{ r: Attempt; title: string }>('COVERREL');
  assert.ok(!r.r.ok && /covered by "Weekly deals"/.test(r.r.err), JSON.stringify(r.r));
  assert.equal(r.title, 'shell relative');
});

// 5. A black capture.
test('a capture that comes back all black is refused with a clear error, not sent as a picture', () => {
  const r = line<Attempt>('BLACK');
  assert.ok(!r.ok && /came back all black/.test(r.err), JSON.stringify(r));
});
