/**
 * Regression test for plans/records/act-loop-iframe-digest.md: buildDigest
 * (addons/assistant/main/electron/actuate.ts) must descend into same-origin iframes, and the
 * existing executeAction dispatcher must be able to act on a ref minted
 * inside one, with NO changes to executeAction's own switch statement or to
 * addons/assistant/act/apply.ts (see that entry's evidence bullets 2 and 5).
 *
 * This file cannot import addons/assistant/main/electron/actuate.ts directly -- like
 * test/act-service.test.ts (see its own header), the 'electron' package
 * only resolves its real BrowserWindow/app API inside the real Electron
 * runtime, and importing a module that pulls in 'electron' under plain
 * tsx/node throws immediately:
 *   "The requested module 'electron' does not provide an export named
 *   'BrowserWindow'"
 * So instead of mocking anything, this test drives the REAL production code
 * out-of-process: it builds addons/assistant/main/electron/actuate.ts for real (the same `tsc -p
 * tsconfig.electron.json` gate this entry's evidence already requires to
 * exit 0), spawns the real Electron binary against a real local HTTP
 * fixture with a same-origin iframe and a genuinely cross-origin one, and
 * asserts on what the real buildDigest/executeAction actually did --
 * stronger proof of reachability than a unit test of a helper could give.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { buildElectron, removeBuild, runProbe } from './support/electron-probe.js';

interface DigestElement {
  frame?: string;
  ref: string;
  role: string;
  name: string;
  value?: string;
  state?: string;
  visible: boolean;
  enabled: boolean;
  secret?: boolean;
}
interface ActionDigest {
  url: string;
  title: string;
  excerpt: string;
  elements: DigestElement[];
}

const here = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.join(here, 'fixtures', 'act-iframe-digest');
const repoRoot = path.join(here, '..');
let build: string | undefined;

// Same-origin case: parent + child served from the identical origin
// (127.0.0.1:<ephemeral>). Cross-origin case: a genuinely different origin --
// different hostname AND different port (localhost:<ephemeral>) -- for the
// negative assertion that cross-origin iframe content is never traversed.
//
// cdp-fixture-ephemeral-ports: both bind an OS-assigned ephemeral port
// (listen(0, ...)) rather than a hardcoded literal, so two worktrees racing
// for the same port fail loudly (an 'error' handler) instead of hanging,
// and can never collide in the first place. Assigned by serveDir() below.
let MAIN_PORT: number;
let CROSS_PORT: number;

/**
 * `transform`, when given, rewrites a served file's body before sending it --
 * used here to template parent.html's `__CROSS_PORT__` placeholder with the
 * cross server's own real (ephemeral, not known until it binds) port. The
 * placeholder can't be a literal number in the static file precisely because
 * the port is no longer a fixed constant.
 */
function serveDir(dir: string, host: string, transform?: (file: string, body: Buffer) => Buffer): Promise<{ server: Server; port: number }> {
  const server = createServer((req, res) => {
    const urlPath = (req.url ?? '/').split('?')[0];
    const file = urlPath === '/' ? '/parent.html' : urlPath;
    // A resource the server never answers, so a page that embeds it never finishes loading.
    if (file === '/never') return;
    try {
      let body = readFileSync(path.join(dir, file));
      if (transform) body = transform(file, body);
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end('not found');
    }
  });
  // listen() is async -- must wait for the real 'listening' event before
  // anything tries to connect, or the very first request races the socket
  // bind and fails with ECONNREFUSED (caught live in this session: the
  // first test run below failed exactly this way). An 'error' handler is
  // still required even with an ephemeral port -- listen(0) can still
  // theoretically hit EADDRINUSE.
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, () => {
      server.removeListener('error', reject);
      const addr = server.address();
      resolve({ server, port: typeof addr === 'object' && addr ? addr.port : 0 });
    });
  });
}

let mainServer: Server;
let crossServer: Server;
let probeOutput: string;
let extrasOutput: string;
let digest1: ActionDigest;
let digest2: ActionDigest;
let digest3: ActionDigest;
let digest4: ActionDigest;

before(async () => {
  // Builds the REAL addons/assistant/main/electron/actuate.ts (and its src/ deps) so the spawned
  // probe below runs the actual production digest/action code, not a copy
  // of it. Same command this entry's evidence bullet 4 already requires to
  // exit 0, so this adds no new build surface.
  build = buildElectron(repoRoot, 'act-iframe');

  // crossServer binds first so its real port is known by the time any
  // request for parent.html arrives -- CROSS_PORT is read inside the
  // mainServer transform closure below, not at call time, so binding order
  // here doesn't actually matter for correctness, only readability.
  const [mainResult, crossResult] = await Promise.all([
    serveDir(fixturesDir, '127.0.0.1', (file, body) =>
      file === '/parent.html'
        ? Buffer.from(body.toString('utf8').replaceAll('__CROSS_PORT__', String(CROSS_PORT)), 'utf8')
        : body,
    ),
    serveDir(fixturesDir, 'localhost'),
  ]);
  mainServer = mainResult.server;
  MAIN_PORT = mainResult.port;
  crossServer = crossResult.server;
  CROSS_PORT = crossResult.port;

  // Must be the ASYNC spawn, not execFileSync: the fixture servers above are
  // in-process http.createServer instances on this same event loop -- a
  // synchronous spawnSync here blocks that loop for the whole child
  // lifetime, so the spawned Electron subprocess's own requests to
  // 127.0.0.1/localhost would never be serviced (caught live in this
  // session as an ETIMEDOUT on the child spawn itself, not a page-load
  // error -- the deadlock, not a slow start).
  const probeScript = path.join(fixturesDir, 'probe.mjs');
  const stdout = await runProbe(probeScript, [`http://127.0.0.1:${MAIN_PORT}/parent.html`], { cwd: repoRoot, build, timeoutMs: 120_000 });
  probeOutput = stdout;

  extrasOutput = await runProbe(path.join(fixturesDir, 'probe-extras.mjs'), [`http://127.0.0.1:${MAIN_PORT}`], { cwd: repoRoot, build, timeoutMs: 120_000 });

  const d1 = probeOutput.match(/DIGEST1:(.*)/);
  const d2 = probeOutput.match(/DIGEST2:(.*)/);
  const d3 = probeOutput.match(/DIGEST3:(.*)/);
  const d4 = probeOutput.match(/DIGEST4:(.*)/);
  if (!d1 || !d2 || !d3 || !d4) {
    throw new Error(`probe did not print all three digests -- raw output:\n${probeOutput}`);
  }
  digest1 = JSON.parse(d1[1]!) as ActionDigest;
  digest2 = JSON.parse(d2[1]!) as ActionDigest;
  digest3 = JSON.parse(d3[1]!) as ActionDigest;
  digest4 = JSON.parse(d4[1]!) as ActionDigest;
});

after(() => {
  removeBuild(build);
  // A held-open request (the /never route) would keep close() waiting forever.
  mainServer?.closeAllConnections();
  crossServer?.closeAllConnections();
  mainServer?.close();
  crossServer?.close();
});

test('buildDigest includes the top-level element unchanged (no regression to existing top-document coverage)', () => {
  const top = digest1.elements.find((e) => e.name === 'Top-level button');
  assert.ok(top, `expected a top-level button in the digest, got: ${JSON.stringify(digest1.elements)}`);
});

test("buildDigest descends into a same-origin iframe and includes its interactive element -- absent before this entry's fix", () => {
  const child = digest1.elements.find((e) => e.name === 'Child button inside same-origin iframe');
  assert.ok(
    child,
    `same-origin iframe button must be in the digest -- this is the coverage gap this entry closes; got: ${JSON.stringify(digest1.elements)}`,
  );
});

test('a same-origin iframe element keeps a stable data-sb-ref across repeated digest builds, exactly like a top-level element', () => {
  const child1 = digest1.elements.find((e) => e.name === 'Child button inside same-origin iframe');
  const child2 = digest2.elements.find((e) => e.name === 'Child button inside same-origin iframe');
  assert.ok(child1 && child2);
  assert.equal(child2!.ref, child1!.ref, 're-injecting the digest script must never reassign an iframe element\'s ref');
});

test("a cross-origin iframe's controls are listed, marked with the frame they sit in, and the page's own are not", () => {
  const cross = digest1.elements.find((e) => e.name === 'Cross-origin button');
  assert.ok(cross, `the cross-origin frame's button must be listed, got: ${JSON.stringify(digest1.elements.map((e) => e.name))}`);
  assert.equal(cross!.frame, `localhost:${CROSS_PORT}`);
  assert.ok(Number(cross!.ref.slice(1)) >= 100_000, `its ref is in its frame's own range, got ${cross!.ref}`);
  assert.equal(digest1.elements.find((e) => e.name === 'Top-level button')!.frame, undefined);
  assert.equal(digest1.elements.find((e) => e.name === 'Child button inside same-origin iframe')!.frame, undefined, 'the same-origin path is unchanged');
});

test('a ref in a cross-origin iframe can be clicked and filled, and keeps its ref across digests', () => {
  assert.equal(digest4.elements.find((e) => e.name === 'clicked in cross frame')?.frame, `localhost:${CROSS_PORT}`, 'the click must have reached the button inside the frame');
  const cross1 = digest1.elements.find((e) => e.name === 'Cross-origin button');
  assert.equal(digest4.elements.find((e) => e.name === 'clicked in cross frame')?.ref, cross1!.ref);
  assert.equal(digest4.elements.find((e) => e.name === 'cross field')?.value, 'typed across origins');
});

test('executeAction (unmodified dispatcher) resolves a click against an iframe-sourced ref to the correct real element -- proven by its own onclick handler actually firing', () => {
  // digest3 is built AFTER probe.mjs executed a real click through
  // executeAction against digest1's iframe button ref. A wrong
  // coordinate/element resolution would leave the name unchanged.
  const clicked = digest3.elements.find((e) => e.name === 'clicked in iframe');
  assert.ok(
    clicked,
    `iframe button's onclick handler should have fired via a correctly-resolved click; got: ${JSON.stringify(digest3.elements)}`,
  );
});

test('executeAction (unmodified dispatcher) resolves a fill against an iframe-sourced textbox ref, and the new value round-trips into the next digest', () => {
  const filled = digest3.elements.find((e) => e.name === 'iframe field');
  assert.ok(filled);
  assert.equal(filled!.value, 'hello from top frame');
});

test('the digest marks password, card and one-time-code fields as secret, and nothing else', () => {
  const byName = (name: string) => digest1.elements.find((e) => e.name === name);
  const plain = byName('Plain field');
  assert.ok(plain, `expected the plain field in the digest, got: ${JSON.stringify(digest1.elements)}`);
  assert.equal(plain!.secret, undefined, 'positive control: an ordinary field is not secret');
  assert.equal(plain!.value, 'plain value');
  for (const name of ['Secret word', 'Card number', 'One-time code']) {
    const el = byName(name);
    assert.ok(el, `expected ${name} in the digest`);
    assert.equal(el!.secret, true, `${name} must be marked secret`);
  }
  // The raw digest still carries the value: withholding is the run's decision (addons/assistant/act/secrets.ts), not the script's.
  assert.equal(byName('Secret word')!.value, 'hunter2');
});

test('a text-free icon rating is listed as a graphic named by its class words, split on whitespace and dashes only', () => {
  const rating = digest1.elements.find((e) => e.role === 'graphic' && e.name.includes('rating'));
  assert.ok(rating, `expected the star rating as a graphic, got: ${JSON.stringify(digest1.elements)}`);
  assert.equal(rating!.name, 'star rating Five');
});

test('a decorative icon named only by a build tool\'s class is not listed', () => {
  const noise = digest1.elements.filter((e) => /P5N0m|svgWrapper|x9Q2/.test(e.name));
  assert.deepEqual(noise, [], `got: ${JSON.stringify(noise)}`);
});

test('a card whose heading is inside its link is not the heading of the links after it, and an icon\'s style sheet is not part of a name', () => {
  const by = (name: string) => digest1.elements.find((e) => e.name === name);
  assert.equal(by('Plans and Packages')?.role, 'link');
  assert.equal(by('Ivy Studio')?.section, 'Most read', 'the card before it is an entry, not its heading');
  assert.ok(by('ChatGPT Ads'), `got: ${JSON.stringify(digest1.elements.filter((e) => /ChatGPT/.test(e.name)).map((e) => e.name))}`);
  assert.ok(digest1.outline?.includes('Plans and Packages'), 'the card\'s heading can still be read by name');
});

test('a link around a cover image takes the image alt as its name', () => {
  assert.ok(digest1.elements.some((e) => e.role === 'link' && e.name === 'Cover of A Light in the Attic'));
});

test('a spacer row that draws nothing is not listed', () => {
  const spacer = digest1.elements.find((e) => e.name.includes('pacer'));
  assert.equal(spacer, undefined, `a layout spacer must not reach the digest, got: ${JSON.stringify(spacer)}`);
});

test('a checkbox shows whether it is ticked instead of its constant "on" value', () => {
  const news = digest1.elements.find((e) => e.name === 'Send me news');
  const terms = digest1.elements.find((e) => e.name === 'Accept terms');
  assert.equal(news?.state, 'checked');
  assert.equal(terms?.state, 'unchecked');
  assert.equal(news?.value, undefined);
});

test('ARIA tabs and a details summary are listed, with which tab is selected and whether the summary is open', () => {
  const overview = digest1.elements.find((e) => e.role === 'tab' && e.name === 'Overview');
  const reviews = digest1.elements.find((e) => e.role === 'tab' && e.name === 'Reviews');
  assert.equal(overview?.state, 'selected');
  assert.ok(reviews, 'the unselected tab must be listed too');
  assert.equal(reviews!.state, undefined);
  assert.equal(digest1.elements.find((e) => e.name === 'Shipping details')?.state, 'collapsed');
});

test("a select's value is the chosen option's text, not its value code", () => {
  const select = digest1.elements.find((e) => e.role === 'select');
  assert.equal(select?.value, 'Medium');
  assert.ok(!select!.name.includes('Small'), `a select's name must not be its options run together, got ${select!.name}`);
});

test('a button inside an open shadow root is listed and clickable through its ref', () => {
  assert.ok(digest1.elements.some((e) => e.name === 'Button inside shadow root'), `got: ${JSON.stringify(digest1.elements.map((e) => e.name))}`);
  assert.ok(digest3.elements.some((e) => e.name === 'clicked in shadow'), 'executeAction must resolve a shadow-root ref to the real button');
});

test('a hover title that says more than the text is added to the name, and left off when it repeats it', () => {
  assert.ok(digest1.elements.some((e) => e.name === '2 hours ago (March 3, 2026 at 4:12 PM)'), `got: ${JSON.stringify(digest1.elements.map((e) => e.name))}`);
  assert.ok(digest1.elements.some((e) => e.name === 'Read the full story'));
});

test("a link the site shortened with an ellipsis is named by its whole title, which is not cut at 80 characters", () => {
  assert.ok(digest1.elements.some((e) => e.name === 'Our Band Could Be Your Life: Scenes from the American Indie Underground, 1981-1991'), `got: ${JSON.stringify(digest1.elements.map((e) => e.name))}`);
});

test('an image with no alt is named by the words of its file name, and a hashed file name is not used', () => {
  assert.ok(digest1.elements.some((e) => e.name === 'Eiffel Tower night'), `got: ${JSON.stringify(digest1.elements.map((e) => e.name))}`);
  assert.ok(!digest1.elements.some((e) => /3f9c|jpg/.test(e.name)), 'a hash is not a name');
});

test('a div made clickable with tabindex is listed as clickable', () => {
  const chip = digest1.elements.find((e) => e.name === 'Sort by price');
  assert.equal(chip?.role, 'clickable', `got: ${JSON.stringify(chip)}`);
});

test('an element carries the nearest heading above it, so a ranked link reads as part of its block', () => {
  assert.equal(digest1.elements.find((e) => e.name === 'Spain begins three days of mourning')?.section, 'Most read');
  assert.equal(digest1.elements.find((e) => e.name === 'Button inside shadow root')?.section, undefined, 'a shadow-root element compares as unrelated');
});

test("a link in a table row carries the row's other cells", () => {
  assert.equal(digest1.elements.find((e) => e.name === 'Nigeria')?.row, '1 | Nigeria | 227,882,945');
});

test('a click on an element covered by something else reports what covers it instead of clicking that', () => {
  const line = probeOutput.match(/COVERED:(.*)/)?.[1];
  assert.match(line ?? '', /covered by "Join our newsletter"/);
});

test('a page that never stops loading still gets a digest, instead of hanging the loop', () => {
  const line = JSON.parse(extrasOutput.match(/HANG:(.*)/)?.[1] ?? 'null') as { stillLoading: boolean; names?: string[]; error?: string } | null;
  assert.ok(line, `no HANG line in: ${extrasOutput}`);
  assert.equal(line!.stillLoading, true, 'positive control: the page really is still loading when the digest is asked for');
  assert.equal(line!.error, undefined, `the digest must come back, got: ${line!.error}`);
  assert.ok(line!.names!.includes('Button on a page that never finishes loading'), `got: ${JSON.stringify(line)}`);
});

test('a page whose main thread is busy ends the digest with a clear timeout error', () => {
  const line = JSON.parse(extrasOutput.match(/BUSY:(.*)/)?.[1] ?? 'null') as { error: string | null; ms?: number } | null;
  assert.ok(line, `no BUSY line in: ${extrasOutput}`);
  assert.match(line!.error ?? 'no error at all', /timed out after 1\.5s/);
  assert.ok(line!.ms! < 4500, `the error must come at the timeout, not when the page frees up (${line!.ms}ms)`);
});

test('an interactive challenge widget is reported as a wall for a person to handle, not read through', () => {
  const walls = JSON.parse(extrasOutput.match(/WALL:(.*)/)?.[1] ?? 'null') as string[] | null;
  assert.deepEqual(walls, ['wall-detected:challenge']);
});

test('an SVG chart is listed with its title, description and the labels drawn into it', () => {
  const chart = digest1.elements.find((e) => e.role === 'chart' && e.name === 'Population by year');
  assert.ok(chart, `got: ${JSON.stringify(digest1.elements.filter((e) => e.role === 'chart'))}`);
  assert.match(chart!.value ?? '', /Line chart of the town population/);
  assert.match(chart!.value ?? '', /1990 \| 2020 \| 12,400 \| 31,900/);
});

test('a canvas chart is listed with its aria-label and fallback text', () => {
  const chart = digest1.elements.find((e) => e.role === 'chart' && e.name === 'Monthly sales');
  assert.ok(chart, `got: ${JSON.stringify(digest1.elements.filter((e) => e.role === 'chart'))}`);
  assert.match(chart!.value ?? '', /Sales rose from 5 to 9 units/);
});

test("a figure's chart takes its caption as its name and carries the table beside it", () => {
  const chart = digest1.elements.find((e) => e.role === 'chart' && e.name === 'Figure 1: Rainfall by month');
  assert.ok(chart, `got: ${JSON.stringify(digest1.elements.filter((e) => e.role === 'chart'))}`);
  assert.match(chart!.value ?? '', /table: Month \| mm ; Jan \| 81/);
});

test('an image is listed by its alt text, or by its caption when it has none, and a decorative one is not listed', () => {
  const images = digest1.elements.filter((e) => e.role === 'image');
  assert.ok(images.some((e) => e.name === 'Aerial photo of the harbour at dusk'), `got: ${JSON.stringify(images)}`);
  assert.ok(images.some((e) => e.name === 'Mayor opening the new bridge'), `got: ${JSON.stringify(images)}`);
  assert.equal(images.length, 2, `the image with nothing to say stays out, got: ${JSON.stringify(images)}`);
});

test('a small chart with no words at all is not listed, so blank canvases do not crowd out controls', () => {
  const charts = digest1.elements.filter((e) => e.role === 'chart');
  assert.equal(charts.length, 3, `the SVG, the canvas and the figure only, got: ${JSON.stringify(charts)}`);
  assert.ok(!charts.slice(0, 2).some((c) => /table:/.test(c.value ?? '')), `a table elsewhere on the page is not the chart's data, got: ${JSON.stringify(charts)}`);
});
