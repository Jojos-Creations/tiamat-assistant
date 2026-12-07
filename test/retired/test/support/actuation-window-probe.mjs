// Run by electron (not node): opens the real hidden --act window from the built app and a plain window as a control,
// has each page try window.open and a file: navigation, and prints what happened as one PROBE_RESULT line.
import { app, BrowserWindow } from 'electron';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { lendBuilt } from './lent-library.mjs';

const [, , repoRoot] = process.argv.filter((a) => !a.startsWith('--'));
await lendBuilt(join(repoRoot, 'dist-electron'));
const { openActuationWindow } = await import(pathToFileURL(join(repoRoot, 'dist-electron/addons/assistant/main/electron/actuate.js')).href);

const dir = mkdtempSync(join(tmpdir(), 'sb-actwin-'));
const target = join(dir, 'target.html');
const start = join(dir, 'start.html');
writeFileSync(target, '<!doctype html><title>target</title><h1 id="t">target</h1>');
writeFileSync(start, '<!doctype html><title>start</title><h1 id="s">start</h1>');
const targetUrl = pathToFileURL(target).href;
const startUrl = pathToFileURL(start).href;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function attempt(win, known) {
  const wc = win.webContents;
  await wc.loadURL(startUrl);
  const before = BrowserWindow.getAllWindows().length;
  // userGesture true so a pop-up blocker is not what refuses window.open: only the window's own handler can.
  await wc.executeJavaScript(`window.open(${JSON.stringify(targetUrl)}); void 0;`, true);
  await sleep(1000);
  const opened = BrowserWindow.getAllWindows().length - before;
  for (const w of BrowserWindow.getAllWindows()) if (!known.has(w)) w.destroy();
  await wc.loadURL(startUrl);
  await wc.executeJavaScript(`location.href = ${JSON.stringify(targetUrl)}; void 0;`, true);
  await sleep(1000);
  return { popupsOpened: opened, urlAfterNavigation: wc.getURL() };
}

app.whenReady().then(async () => {
  const hidden = openActuationWindow('persist:actuation-probe');
  const control = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true } });
  const known = new Set(BrowserWindow.getAllWindows());
  const result = { startUrl, targetUrl, actuation: await attempt(hidden, known), control: await attempt(control, known) };
  console.log(`PROBE_RESULT ${JSON.stringify(result)}`);
  app.exit(0);
});
