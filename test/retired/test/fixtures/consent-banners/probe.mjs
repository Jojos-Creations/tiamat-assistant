// Runs under the REAL Electron binary, on a hidden window, with a fresh profile: the vendored uBlock Origin loaded the
// way electron/main.ts loads it, with no filter added by this probe, so only what the app itself selects can hide
// anything. Opens the fixture pages with Global Privacy Control on and prints one line:
//   RESULT:{ ... }
// See test/consent-banners.test.ts. Pages are served under made-up hostnames: uBlock turns generic cosmetic filtering
// off for 127.0.0.1.
import { app, BrowserWindow, session, webContents } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pathToFileURL as builtUrl } from 'node:url';
import { join as builtJoin } from 'node:path';
// The compiled electron/ this run's test built for it alone (ELECTRON_BUILD_DIR, set by test/support/electron-probe.ts).
const built = (file) => builtUrl(builtJoin(process.env.ELECTRON_BUILD_DIR, file)).href;
const { bridgeUBlockCosmeticCss } = await import(built('electron/ublock-cosmetic.js'));
const { sendGlobalPrivacyControl } = await import(built('electron/gpc.js'));

const here = path.dirname(fileURLToPath(import.meta.url));
const extensionPath = path.join(here, '../../../vendor/ublock-origin/uBlock0.chromium');
const [generalUrl, specificUrl] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PARTITION = 'persist:consent-banners-probe';

app.commandLine.appendSwitch('host-resolver-rules', 'MAP consent-test.example 127.0.0.1, MAP algonquincollege.com 127.0.0.1');

async function main() {
  const watchdog = setTimeout(() => {
    console.log('WATCHDOG: probe took more than 150s');
    app.exit(2);
  }, 150_000);
  app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'consent-banners-')));
  await app.whenReady();
  app.on('window-all-closed', () => {});

  let background = null;
  const shimLog = [];
  app.on('web-contents-created', (_event, contents) => {
    if (contents.getType() !== 'backgroundPage') return;
    background = contents;
    contents.on('console-message', (event) => {
      const text = String(event.message ?? '');
      if (/electron-api-shim|cookie|error/i.test(text)) shimLog.push(text.slice(0, 200));
    });
  });
  bridgeUBlockCosmeticCss((tabId) => webContents.fromId(tabId));

  const ses = session.fromPartition(PARTITION);
  await ses.extensions.loadExtension(extensionPath);
  for (let i = 0; i < 100 && !background; i++) await sleep(100);
  if (!background) throw new Error('uBlock background page never appeared');

  const inBackground = (body) => background.executeJavaScript(`(async () => {
    const ub = (await import('./js/background.js')).default;
    const engine = (await import('./js/cosmetic-filtering.js')).default;
    ${body}
  })()`);
  const waitFor = async (what, check) => {
    for (let i = 0; i < 150; i++) {
      if (await check()) return true;
      await sleep(400);
    }
    console.error(`probe: gave up waiting for ${what}`);
    return false;
  };
  // A class only the cookie-notice list names, so the engine holding it means that list compiled.
  const engineHolds = `(() => { for (const bucket of engine.lowlyGeneric.values()) if (String(bucket).includes('onetrust-pc-dark-filter')) return true; return false; })()`;
  const listLoaded = await waitFor('the cookie-notice hides to load', () => inBackground(`return ub.readyToFilter === true && ${engineHolds};`));
  // uBlock recompiles its lists a few times after launch; a page opened mid-reload gets no answer. Wait until it holds still.
  let steady = 0;
  let last = '';
  for (let i = 0; i < 120 && steady < 6; i++) {
    const now = await inBackground(`return ub.readyToFilter + ':' + engine.lowlyGeneric.size + ':' + ub.selectedFilterLists.length;`);
    steady = now === last && now.startsWith('true:') ? steady + 1 : 0;
    last = now;
    await sleep(500);
  }
  const lists = await inBackground(`return { selected: ub.selectedFilterLists.slice(), imported: (ub.userSettings.importedLists || []).slice() };`);

  const win = new BrowserWindow({ show: false, webPreferences: { partition: PARTITION, sandbox: true, contextIsolation: true } });
  // As addons/assistant/main/electron/actuate.ts does: a first document, then the signal, acknowledged before the first real page.
  await win.loadURL('about:blank');
  await sendGlobalPrivacyControl(win.webContents);
  const display = (id) => `(() => { const e = document.getElementById(${JSON.stringify(id)}); return e ? getComputedStyle(e).display : 'missing'; })()`;
  const js = (code) => win.webContents.mainFrame.executeJavaScript(code);

  // Hide rules arrive a moment after load (the content script asks, uBlock answers); a load that got no answer is retried.
  const openUntil = async (url, done, read) => {
    let r;
    for (let load = 1; load <= 3; load++) {
      await win.loadURL(url);
      const at = Date.now();
      r = await read();
      while (!done(r) && Date.now() - at < 8_000) {
        await sleep(300);
        r = await read();
      }
      r.loads = load;
      if (done(r)) break;
    }
    return r;
  };

  const general = await openUntil(generalUrl, (r) => r.staticBanner === 'none' && r.lateBanner === 'none', async () => ({
    staticBanner: await js(display('onetrust-banner-sdk')),
    lateBanner: await js(display('late-banner')),
    otherSitesId: await js(display('accn-cookie-consent-wrapper')),
    article: await js(display('article')),
  }));
  general.lateAdded = await js('window.__lateAdded === true');
  general.accepted = await js('window.__accepted');
  general.cookie = await js('document.cookie');
  general.gpc = await js('window.__gpc');

  const specific = await openUntil(specificUrl, (r) => r.banner === 'none', async () => ({
    banner: await js(display('accn-cookie-consent-wrapper')),
    article: await js(display('article')),
  }));
  specific.accepted = await js('window.__accepted === true');

  const cookies = await ses.cookies.get({});
  console.log('RESULT:' + JSON.stringify({ listLoaded, steady: steady >= 6, lists, general, specific, cookies: cookies.map((c) => c.name), shimLog: shimLog.slice(0, 10) }));
  clearTimeout(watchdog);
  app.exit(0);
}

main().catch((err) => {
  console.error('probe failed:', err);
  app.exit(1);
});
