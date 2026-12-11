// Runs under the REAL Electron binary, once per input mode. One line of output per case, read by
// test/act-script-input.test.ts:
//   CLICK:  the isTrusted flag of each click the plain button saw, and how many the trusted-only button accepted.
//   FILL:   the field's value and its input events after a fill.
//   ENTER:  where the page is after a fill that ends in Enter.
import { app, BrowserWindow } from 'electron';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const base = process.argv[2];
const build = process.argv[3];
await (await import(pathToFileURL(path.join(process.cwd(), 'test/support/lent-library.mjs')).href)).lendBuilt(build);
const load = (name) => import(pathToFileURL(path.join(build, 'addons', 'assistant', 'main', 'electron', name)).href);
// The add-on's register says whether the app is packaged, and a packaged app ignores ACT_SCRIPT_INPUT (act/dev-env.ts).
// This probe loads the modules without register, so it says it here, from the same flag: false for this script under the
// Electron binary.
(await import(pathToFileURL(path.join(build, 'addons', 'assistant', 'act', 'dev-env.js')).href)).setPackaged(app.isPackaged);

for (const name of ['show', 'showInactive', 'focus', 'moveTop']) BrowserWindow.prototype[name] = () => {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function openPage(file) {
  const win = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
  const ready = new Promise((resolve) => win.webContents.once('did-finish-load', resolve));
  win.loadURL(`${base}/${file}`).catch(() => {});
  await Promise.race([ready, sleep(6000)]);
  await sleep(400);
  return win;
}

async function main() {
  await app.whenReady();
  const { buildDigest, executeAction } = await load('actuate.js');
  const win = await openPage('page.html');
  const wc = win.webContents;
  const refOf = async (name) => {
    const digest = await buildDigest(wc);
    const el = digest.elements.find((e) => e.name === name);
    if (!el) throw new Error(`no element named ${name}: ${JSON.stringify(digest.elements.map((e) => e.name))}`);
    return el.ref;
  };
  const seen = () => wc.executeJavaScript('JSON.stringify(window.seen)').then(JSON.parse);

  await executeAction(wc, { type: 'click', ref: await refOf('Trusted only') });
  await executeAction(wc, { type: 'click', ref: await refOf('Count me') });
  await executeAction(wc, { type: 'click', ref: await refOf('Count me') });
  const afterClicks = await seen();
  console.log(`CLICK:${JSON.stringify({ any: afterClicks.any, strict: afterClicks.strict })}`);

  await executeAction(wc, { type: 'fill', ref: await refOf('Search'), value: 'tiamat' });
  const value = await wc.executeJavaScript('document.getElementById("q").value');
  console.log(`FILL:${JSON.stringify({ value, input: (await seen()).input })}`);

  await executeAction(wc, { type: 'fill', ref: await refOf('Search'), value: 'coil\n' });
  await sleep(500);
  console.log(`ENTER:${JSON.stringify({ url: wc.getURL().replace(base, '') })}`);
  app.exit(0);
}

main().catch((err) => {
  console.error(err);
  app.exit(1);
});
