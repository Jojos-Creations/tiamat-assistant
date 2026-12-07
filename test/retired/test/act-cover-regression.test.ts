/**
 * Regression suite for the covered-click rule (addons/assistant/main/electron/cover-info.ts, used by clickRef in addons/assistant/main/electron/actuate.ts).
 *
 * Thirty pages in test/fixtures/act-cover-regression, each with one control named "Target":
 *   fp*  a layer that merely looks like it covers (a badge over part of the control, a z-index sibling beside it, a
 *        sticky header over its edge, a dialog's own header, a stretched link): the click must reach the Target.
 *   s*   a clickable skin over the Target (no words, no controls of its own, inside its box): the click reaches it.
 *   rc*  a real cover (a banner, strip, header, hero text, a promo layer with a Close of its own): the click must be
 *        refused, with the close control named when the cover has one, never land silently on the cover.
 *
 * Runs the real, compiled executeAction under the real Electron binary (hidden windows only), like
 * test/act-settle-read-reveal.test.ts.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { buildElectron, removeBuild, runProbe } from './support/electron-probe.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.join(here, 'fixtures', 'act-cover-regression');
const repoRoot = path.join(here, '..');
let build: string | undefined;

type Result = { outcome: 'CLICKED' | 'REJECTED' | 'SILENT-MISCLICK' | 'NO-TARGET' | 'PROBE-ERROR'; title?: string; err?: string | null };
const results = new Map<string, Result>();
let server: Server;

// Real covers that name a close control in the rejection; the rest are refused with "close or scroll past that first".
// (rc05-07 hold an "OK" only: an accept-type control is never offered as the closer.)
const hasClose = (name: string) => !/^rc(05|06|07|08|10)-/.test(name);

before(async () => {
  const probe = path.join(fixturesDir, 'probe.mjs');
  assert.ok(existsSync(probe), 'the probe script exists, so Electron is never launched on a missing file');
  build = buildElectron(repoRoot, 'act-cover');
  server = createServer((req, res) => {
    try {
      const file = (req.url ?? '/').split('?')[0]!.slice(1);
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(readFileSync(path.join(fixturesDir, path.basename(file))));
    } catch {
      res.writeHead(404);
      res.end();
    }
  });
  const port = await new Promise<number>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port));
  });
  const stdout = await runProbe(probe, [`http://127.0.0.1:${port}`], { cwd: repoRoot, build, timeoutMs: 220_000 });
  for (const m of stdout.matchAll(/^([\w.-]+\.html):(\{.*\})$/gm)) results.set(m[1]!, JSON.parse(m[2]!) as Result);
});

after(() => {
  removeBuild(build);
  server?.closeAllConnections();
  server?.close();
});

const pages = readdirSync(fixturesDir).filter((f) => f.endsWith('.html')).sort();

test('the suite is not empty: every fixture page produced a result', () => {
  assert.equal(pages.length, 30);
  assert.equal(pages.filter((p) => results.has(p)).length, 30, [...results.keys()].join(' '));
});

for (const page of pages) {
  const name = page.replace(/\.html$/, '');
  if (/^rc/.test(name)) {
    test(`${name}: a real cover is refused, not clicked through`, () => {
      const r = results.get(page);
      assert.ok(r, `no result for ${page}`);
      assert.equal(r.outcome, 'REJECTED', JSON.stringify(r));
      assert.match(r.err ?? '', /is covered by/);
      if (hasClose(name)) assert.match(r.err ?? '', /its close control is ref e\d+/, 'it names the control that closes the cover');
    });
  } else {
    test(`${name}: the click reaches the Target`, () => {
      const r = results.get(page);
      assert.ok(r, `no result for ${page}`);
      assert.equal(r.outcome, 'CLICKED', JSON.stringify(r));
    });
  }
}
