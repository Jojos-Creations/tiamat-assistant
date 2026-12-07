/**
 * Cookie banners are hidden in the app and never answered, end to end: the real Electron binary, the vendored uBlock
 * Origin with only the lists the app itself selects (the probe adds no filter), the cookie-notice hides from
 * assets/simplebrowser/consent-hides.txt, and Global Privacy Control from electron/gpc.ts. The fixture banners carry
 * Accept buttons that record a press and write a consent cookie, so an answer would show.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { buildElectron, removeBuild, runProbe } from './support/electron-probe.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.join(here, 'fixtures', 'consent-banners');
const repoRoot = path.join(here, '..');
let build: string | undefined;
const CONSENT_HIDES = 'assets/simplebrowser/consent-hides.txt';
const ANSWERING_LISTS = ['fanboy-cookiemonster', 'ublock-cookies-easylist', 'ublock-cookies-adguard'];

interface Result {
  listLoaded: boolean;
  steady: boolean;
  lists: { selected: string[]; imported: string[] };
  general: { staticBanner: string; lateBanner: string; otherSitesId: string; article: string; lateAdded: boolean; accepted: string[]; cookie: string; gpc: unknown; loads: number };
  specific: { banner: string; article: string; accepted: boolean; loads: number };
  cookies: string[];
  shimLog: string[];
}

let server: Server;
const gpcByPath = new Map<string, string | undefined>();
let probeOutput = '';
let result: Result;

before(async () => {
  build = buildElectron(repoRoot, 'consent-banners');
  server = createServer((req, res) => {
    const file = (req.url ?? '/').split('?')[0]!;
    gpcByPath.set(`${req.headers.host?.split(':')[0]}${file}`, req.headers['sec-gpc'] as string | undefined);
    try {
      const body = readFileSync(path.join(fixturesDir, file === '/' ? 'page.html' : file));
      res.writeHead(200, { 'content-type': 'text/html' });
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
  // Async spawn: the fixture server shares this event loop.
  const stdout = await runProbe(path.join(fixturesDir, 'probe.mjs'), [`http://consent-test.example:${port}/page.html`, `http://algonquincollege.com:${port}/specific.html`], { cwd: repoRoot, build, timeoutMs: 170_000 });
  probeOutput = stdout;
  const line = stdout.match(/^RESULT:(.*)$/m);
  if (!line) throw new Error(`probe printed no RESULT line -- raw output:\n${stdout}`);
  result = JSON.parse(line[1]!) as Result;
});

after(() => {
  removeBuild(build);
  server?.closeAllConnections();
  server?.close();
});

const why = () => JSON.stringify(result);

test('the probe really ran: uBlock compiled the cookie-notice hides (a probe that did not run proves nothing)', () => {
  assert.equal(result.listLoaded, true, `the cosmetic engine never held a consent-hides rule -- raw output:\n${probeOutput}`);
});

test('the app selects its hide-only cookie list and none of the stock lists that click Accept', () => {
  const ours = result.lists.selected.filter((key) => key.endsWith('/' + CONSENT_HIDES));
  assert.equal(ours.length, 1, why());
  assert.deepEqual(result.lists.selected.filter((key) => ANSWERING_LISTS.includes(key)), [], why());
});

test('a banner in the page markup is hidden, and the page itself is not', () => {
  assert.equal(result.general.article, 'block', 'positive control: the page rendered');
  assert.equal(result.general.staticBanner, 'none', why());
});

test('a banner a script draws after load is hidden too', () => {
  assert.equal(result.general.lateAdded, true, 'the late banner really was added');
  assert.equal(result.general.lateBanner, 'none', why());
});

test('a site-specific rule hides its banner on that site only', () => {
  assert.equal(result.specific.article, 'block', 'positive control: the page rendered');
  assert.equal(result.specific.banner, 'none', why());
  assert.equal(result.general.otherSitesId, 'block', `the rule is scoped to algonquincollege.com: ${why()}`);
});

test('nothing answers the banner: no Accept pressed, no consent cookie written', () => {
  assert.deepEqual(result.general.accepted, [], why());
  assert.equal(result.specific.accepted, false, why());
  assert.equal(result.general.cookie, '', why());
  assert.deepEqual(result.cookies.filter((name) => name === 'consent'), [], why());
});

test('pages are sent Global Privacy Control: the Sec-GPC header and navigator.globalPrivacyControl', () => {
  assert.equal(gpcByPath.get('consent-test.example/page.html'), '1', JSON.stringify([...gpcByPath]));
  assert.equal(gpcByPath.get('algonquincollege.com/specific.html'), '1', JSON.stringify([...gpcByPath]));
  assert.equal(result.general.gpc, true, why());
});
