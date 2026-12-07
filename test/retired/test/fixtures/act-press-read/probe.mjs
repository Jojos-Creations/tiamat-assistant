// Runs under the real Electron binary: the digest and the live read of what pressing "Submit order" would send (pressContextOf),
// for each address in argv[2] (a JSON list). Every host name resolves to the loopback server, so a page can sit at
// httpbin.org or at a shop's name. Each address in argv[3] (a JSON list) is also really submitted with the production submitRef
// after its read, so the server can record where the post landed. Printed as one line. See test/act-press-read.test.ts.
import { app, BrowserWindow } from 'electron';
import { buildDigest } from '../../../dist-electron/addons/assistant/main/electron/actuate.js';
import { pressContextOf } from '../../../dist-electron/addons/assistant/main/electron/actuate-press.js';
import { submitRef } from '../../../dist-electron/addons/assistant/main/electron/actuate-submit.js';

app.commandLine.appendSwitch('host-resolver-rules', 'MAP * 127.0.0.1');

async function main() {
  await app.whenReady();
  app.on('window-all-closed', () => {});
  const win = new BrowserWindow({ show: false, width: 900, height: 900, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
  const out = {};
  const submitted = new Set(JSON.parse(process.argv[3] ?? '[]'));
  for (const url of JSON.parse(process.argv[2])) {
    await win.loadURL(url);
    const digest = await buildDigest(win.webContents);
    const button = digest.elements.find((e) => /^submit order$/i.test(e.name));
    const field = digest.elements.find((e) => e.role === 'textbox');
    out[url] = {
      digest,
      button: button ? button.ref : null,
      click: button ? await pressContextOf(win.webContents, button.ref, 'click') : null,
      submit: field ? await pressContextOf(win.webContents, field.ref, 'submit') : null,
    };
    if (submitted.has(url) && field) {
      // The post is on the server once the page it answers with has loaded; a fixed pause lets the next loadURL cancel a
      // submit that a loaded container has not yet sent.
      const posted = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`submit of ${url} never loaded the page it posts to`)), 30_000);
        win.webContents.once('did-finish-load', () => { clearTimeout(timer); resolve(); });
      });
      // A window that has not drawn yet drops its first synthesized click, so let it draw before the submit.
      await win.webContents.executeJavaScript('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))');
      await submitRef(win.webContents, field.ref);
      await posted;
    }
  }
  console.log('PROBE:' + JSON.stringify(out));
  app.exit(0);
}

main().catch((err) => {
  console.error('probe failed:', err);
  app.exit(1);
});
