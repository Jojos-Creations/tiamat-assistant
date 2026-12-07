// Run by electron (not node): the real hidden --act window with a guard held on it, two local servers standing for two
// sites, and pages that try to leave by redirect, script, meta refresh and a form posting into a frame. Prints one PROBE_RESULT line.
import { app } from 'electron';
import http from 'node:http';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { lendBuilt } from './lent-library.mjs';

const [, , repoRoot] = process.argv.filter((a) => !a.startsWith('--'));
await lendBuilt(join(repoRoot, 'dist-electron'));
const { openActuationWindow } = await import(pathToFileURL(join(repoRoot, 'dist-electron/addons/assistant/main/electron/actuate.js')).href);
const { guardNavigation } = await import(pathToFileURL(join(repoRoot, 'dist-electron/addons/assistant/main/electron/actuation-hooks.js')).href);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const listen = (handler) => new Promise((res) => { const s = http.createServer(handler); s.listen(0, '127.0.0.1', () => res(s)); });

let bHits = 0;
const b = await listen((req, res) => { bHits++; res.setHeader('content-type', 'text/html'); res.end('<h1>b</h1>'); });
const bUrl = `http://127.0.0.1:${b.address().port}/landed`;
const page = (body) => `<!doctype html><title>a</title>${body}`;
const a = await listen((req, res) => {
  res.setHeader('content-type', 'text/html');
  if (req.url === '/redirect') { res.statusCode = 302; res.setHeader('location', bUrl); res.end(); }
  else if (req.url === '/script') res.end(page(`<script>setTimeout(() => { location.href = ${JSON.stringify(bUrl)}; }, 100)</script>`));
  else if (req.url === '/meta') res.end(page(`<meta http-equiv="refresh" content="0;url=${bUrl}">`));
  else if (req.url === '/frame') res.end(page(`<iframe name="f" src="/inner"></iframe><form id="p" method="post" action="${bUrl}" target="f"></form><script>setTimeout(() => document.getElementById('p').submit(), 300)</script>`));
  else if (req.url === '/blank') res.end(page(`<iframe name="f"></iframe><form id="p" method="post" action="${bUrl}" target="f"></form><script>setTimeout(() => document.getElementById('p').submit(), 300)</script>`));
  else res.end(page('<p>inner</p>'));
});
const aUrl = (p) => `http://127.0.0.1:${a.address().port}${p}`;

app.whenReady().then(async () => {
  const win = openActuationWindow('persist:nav-hooks-probe');
  const wc = win.webContents;
  let seen = [];
  let allowAll = false;
  guardNavigation(wc, (move) => {
    seen.push({ kind: move.kind, steered: move.steered ?? null, to: move.url === bUrl ? 'b' : 'other' });
    return allowAll || move.url !== bUrl;
  });
  const result = {};
  for (const name of ['redirect', 'script', 'meta', 'frame', 'blank']) {
    seen = [];
    bHits = 0;
    await wc.loadURL(aUrl(`/${name}`)).catch(() => {});
    await sleep(1200);
    result[name] = { seen: seen.filter((m) => m.to === 'b'), bHits, url: wc.getURL() };
  }
  seen = [];
  bHits = 0;
  allowAll = true;
  await wc.loadURL(aUrl('/redirect')).catch(() => {});
  await sleep(500);
  result.control = { bHits, url: wc.getURL() };
  console.log(`PROBE_RESULT ${JSON.stringify(result)}`);
  app.exit(0);
});
