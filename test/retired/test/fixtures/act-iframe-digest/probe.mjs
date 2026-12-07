// Runs under the REAL Electron binary (not tsx/node -- 'electron' only
// resolves its real API inside the Electron runtime). Loads process.argv[2]
// in a hidden window and calls the REAL, compiled buildDigest twice (two
// simulated turns), printing both digests so the caller can assert both on
// content and on ref stability across turns. See
// test/act-iframe-digest.test.ts, which spawns this file as a subprocess.
import { app, BrowserWindow } from 'electron';
import { pathToFileURL as builtUrl } from 'node:url';
import { join as builtJoin } from 'node:path';
// The compiled electron/ this run's test built for it alone (ELECTRON_BUILD_DIR, set by test/support/electron-probe.ts).
const built = (file) => builtUrl(builtJoin(process.env.ELECTRON_BUILD_DIR, file)).href;
await (await import(builtUrl(builtJoin(process.cwd(), 'test/support/lent-library.mjs')).href)).lendBuilt(process.env.ELECTRON_BUILD_DIR);
const { buildDigest, executeAction } = await import(built('addons/assistant/main/electron/actuate.js'));

async function main() {
  const url = process.argv[2];
  if (!url) {
    console.error('usage: electron probe.mjs <url>');
    app.exit(1);
    return;
  }

  await app.whenReady();
  const win = new BrowserWindow({
    show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });

  await win.loadURL(url);
  const digest1 = await buildDigest(win.webContents);
  const digest2 = await buildDigest(win.webContents);

  console.log(`DIGEST1:${JSON.stringify(digest1)}`);
  console.log(`DIGEST2:${JSON.stringify(digest2)}`);

  // Prove executeAction (unmodified dispatcher, see addons/assistant/main/electron/actuate.ts) can
  // actually ACT on an iframe-sourced ref, not just that the ref is listed --
  // a wrong coordinate/element resolution would leave these unchanged.
  const childBtn = digest1.elements.find((e) => e.name.includes('Child button inside same-origin iframe'));
  const childInput = digest1.elements.find((e) => e.name === 'iframe field');
  if (childBtn) {
    await executeAction(win.webContents, { type: 'click', ref: childBtn.ref });
  }
  if (childInput) {
    await executeAction(win.webContents, { type: 'fill', ref: childInput.ref, value: 'hello from top frame' });
  }
  const shadowBtn = digest1.elements.find((e) => e.name === 'Button inside shadow root');
  if (shadowBtn) {
    await executeAction(win.webContents, { type: 'click', ref: shadowBtn.ref });
  }
  const digest3 = await buildDigest(win.webContents);
  console.log(`DIGEST3:${JSON.stringify(digest3)}`);
  // A button, then a field, inside the cross-origin iframe: refs the page itself cannot reach.
  const crossBtn = digest1.elements.find((e) => e.name === 'Cross-origin button');
  const crossField = digest1.elements.find((e) => e.name === 'cross field');
  if (crossBtn) await executeAction(win.webContents, { type: 'click', ref: crossBtn.ref });
  if (crossField) await executeAction(win.webContents, { type: 'fill', ref: crossField.ref, value: 'typed across origins' });
  console.log(`DIGEST4:${JSON.stringify(await buildDigest(win.webContents))}`);
  // A button under a fixed banner: the click must report the banner, not land on it silently.
  const covered = digest1.elements.find((e) => e.name === 'Button under a banner');
  try {
    await executeAction(win.webContents, { type: 'click', ref: covered.ref });
    console.log('COVERED:clicked');
  } catch (err) {
    console.log(`COVERED:${err.message}`);
  }

  app.exit(0);
}

main().catch((err) => {
  console.error('probe failed:', err);
  app.exit(1);
});
