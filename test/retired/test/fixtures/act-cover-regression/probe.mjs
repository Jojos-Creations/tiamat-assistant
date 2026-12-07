// Runs under the REAL Electron binary (hidden windows only): clicks the control named "Target" on each page in this
// directory through the compiled executeAction, and prints one `NAME:json` line per page with what happened.
// See test/act-cover-regression.test.ts. Argument 1 is the base URL of a server that serves this directory.
import { app, BrowserWindow } from 'electron';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pathToFileURL as builtUrl } from 'node:url';
import { join as builtJoin } from 'node:path';
// The compiled electron/ this run's test built for it alone (ELECTRON_BUILD_DIR, set by test/support/electron-probe.ts).
const built = (file) => builtUrl(builtJoin(process.env.ELECTRON_BUILD_DIR, file)).href;
await (await import(builtUrl(builtJoin(process.cwd(), 'test/support/lent-library.mjs')).href)).lendBuilt(process.env.ELECTRON_BUILD_DIR);
const { buildDigest, navigate, executeAction, openActuationWindow } = await import(built('addons/assistant/main/electron/actuate.js'));

for (const name of ['show', 'showInactive', 'focus', 'moveTop']) BrowserWindow.prototype[name] = () => {};
app.setPath('userData', mkdtempSync(join(tmpdir(), 'sb-cover-regression-')));
const base = process.argv[2];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const here = dirname(fileURLToPath(import.meta.url));

async function main() {
  await app.whenReady();
  app.on('window-all-closed', () => {});
  const files = readdirSync(here).filter((f) => f.endsWith('.html')).sort();
  for (const f of files) {
    const win = openActuationWindow('cover-' + f.replace(/\W/g, ''));
    const wc = win.webContents;
    let result;
    try {
      await navigate(wc, `${base}/${f}`);
      // A hidden window under load can drop the first real mouse event; an input event after the load settles the input path.
      wc.sendInputEvent({ type: 'mouseMove', x: 1, y: 1 });
      await sleep(50);
      const d = await buildDigest(wc);
      const t = d.elements.find((e) => e.name === 'Target');
      if (!t) result = { outcome: 'NO-TARGET' };
      else {
        const clickOnce = async () => {
          let err = null;
          try {
            await executeAction(wc, { type: 'click', ref: t.ref });
          } catch (e) {
            err = String(e.message).slice(0, 300);
          }
          await sleep(250);
          return { err, title: wc.getTitle() };
        };
        let { err, title } = await clickOnce();
        // Retry once only when the click did nothing at all: the page shows no effect AND no cover error was given. A click that
        // was refused (an error) is never retried, so a refusal can never turn into a pass.
        let retried = false;
        if (title !== 'target clicked' && !err) {
          retried = true;
          ({ err, title } = await clickOnce());
        }
        result = { outcome: title === 'target clicked' ? 'CLICKED' : err ? 'REJECTED' : 'SILENT-MISCLICK', title, err, retried };
      }
    } catch (e) {
      result = { outcome: 'PROBE-ERROR', err: String((e && e.stack) || e).slice(0, 300) };
    }
    console.log(`${f}:${JSON.stringify(result)}`);
    win.destroy();
    await sleep(100);
  }
  app.exit(0);
}
setTimeout(() => { console.log('WATCHDOG'); app.exit(3); }, 200000);
main().catch((e) => { console.log('PROBE FAILED ' + ((e && e.stack) || e)); app.exit(1); });
