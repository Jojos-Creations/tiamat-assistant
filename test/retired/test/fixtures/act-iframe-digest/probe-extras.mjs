// Runs under the REAL Electron binary. Three page-level cases for buildDigest, one line of output each:
//   HANG:  a page that never stops loading (an iframe whose server never answers) still gets a digest.
//   BUSY:  a page whose main thread is busy gives a clear timeout error rather than hanging.
//   WALL:  an interactive challenge widget is reported as a wall event (and handed to the person), not read through.
// See test/act-iframe-digest.test.ts.
import { app, BrowserWindow } from 'electron';
import { pathToFileURL as builtUrl } from 'node:url';
import { join as builtJoin } from 'node:path';
// The compiled electron/ this run's test built for it alone (ELECTRON_BUILD_DIR, set by test/support/electron-probe.ts).
const built = (file) => builtUrl(builtJoin(process.env.ELECTRON_BUILD_DIR, file)).href;
await (await import(builtUrl(builtJoin(process.cwd(), 'test/support/lent-library.mjs')).href)).lendBuilt(process.env.ELECTRON_BUILD_DIR);
const { buildDigest, onWallEvent, setChallengeSettleMs } = await import(built('addons/assistant/main/electron/actuate.js'));

// A wall hand-off would show the window; a test run must never put one on screen.
for (const name of ['show', 'showInactive', 'focus', 'moveTop']) BrowserWindow.prototype[name] = () => {};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const base = process.argv[2];

async function openPage(file) {
  const win = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
  // loadURL only settles when every frame has loaded, which the hang page never does: wait for the document itself.
  const domReady = new Promise((resolve) => win.webContents.once('dom-ready', resolve));
  win.loadURL(`${base}/${file}`).catch(() => {});
  await Promise.race([domReady, sleep(5000)]);
  return win;
}

async function main() {
  await app.whenReady();
  app.on('window-all-closed', () => {});

  const hang = await openPage('hang.html');
  await sleep(500);
  const hangLoading = hang.webContents.isLoading();
  try {
    const d = await Promise.race([buildDigest(hang.webContents), sleep(8000).then(() => { throw new Error('test gave up after 8s: buildDigest hung'); })]);
    console.log('HANG:' + JSON.stringify({ stillLoading: hangLoading, names: d.elements.map((e) => e.name) }));
  } catch (err) {
    console.log('HANG:' + JSON.stringify({ stillLoading: hangLoading, error: String(err.message) }));
  }
  hang.destroy();

  const busy = await openPage('busy.html');
  await sleep(600);
  const t0 = Date.now();
  try {
    await buildDigest(busy.webContents, 1500);
    console.log('BUSY:' + JSON.stringify({ error: null }));
  } catch (err) {
    console.log('BUSY:' + JSON.stringify({ error: String(err.message), ms: Date.now() - t0 }));
  }
  busy.destroy();

  const walls = [];
  const stop = onWallEvent((e) => walls.push(`${e.type}:${e.kind}`));
  const wall = await openPage('awswaf.html');
  await sleep(300);
  // The hand-off waits for a person, so it never returns on its own: give it two seconds to announce itself, after a
  // short wait for the check to pass on its own (this one never does).
  setChallengeSettleMs(500);
  await Promise.race([buildDigest(wall.webContents).catch(() => {}), sleep(2000)]);
  stop();
  console.log('WALL:' + JSON.stringify(walls));
  wall.destroy();
  app.exit(0);
}

main().catch((err) => {
  console.error('probe failed:', err);
  app.exit(1);
});
