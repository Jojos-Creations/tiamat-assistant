// Runs under the REAL Electron binary (never shows a window, and uses ONE window: a second one crashes the renderer
// in the sandbox). argv: <base url, no trailing slash> <userData dir>.
//  1. Loads <base>/banner.html, builds the real digest, calls the REAL compiled consentContextOf (the consent guard's
//     page reader) on the Accept control and on an ordinary page control, and judges the Accept with judgeConsentClick.
//  2. Checks the live wiring of the cookie-consent setting: setAcceptCookiesWhenNeeded -> liveDeps().acceptCookiesWhenNeeded.
//  3. Drives the REAL compiled startRun loop (real buildDigest, executeAction and consentContextOf; only the model's
//     proposal is scripted) over banner pages, one scripted action each, and reports what reached the page and what the
//     page's own handlers counted.
// See test/act-consent-reader.test.ts, which spawns this file as a subprocess.
import { app, BrowserWindow } from 'electron';
import { pathToFileURL as builtUrl } from 'node:url';
import { join as builtJoin } from 'node:path';
// The compiled electron/ this run's test built for it alone (ELECTRON_BUILD_DIR, set by test/support/electron-probe.ts).
const built = (file) => builtUrl(builtJoin(process.env.ELECTRON_BUILD_DIR, file)).href;
await (await import(builtUrl(builtJoin(process.cwd(), 'test/support/lent-library.mjs')).href)).lendBuilt(process.env.ELECTRON_BUILD_DIR);
const { buildDigest, consentContextOf, executeAction } = await import(built('addons/assistant/main/electron/actuate.js'));
const { judgeConsentClick } = await import(built('addons/assistant/act/consent.js'));
const { startRun } = await import(built('addons/assistant/main/electron/act-service.js'));
const { consentReadOf } = await import(built('addons/assistant/main/electron/consent-reads.js'));
const { consentTracesOf } = await import(built('addons/assistant/main/electron/consent-traces-read.js'));
const { liveDeps, setAcceptCookiesWhenNeeded } = await import(built('addons/assistant/main/electron/act-live-deps.js'));

const byName = (d, name) => d.elements.find((e) => e.name === name);

// [label, page, make(digest) -> the one action the scripted model proposes]
const LOOP_CASES = [
  ['form: Enter in the Marketing checkbox', 'form', (d) => ({ type: 'fill', ref: byName(d, 'Marketing').ref, value: '\n' })],
  ['form: Enter after typing in the email field', 'form', (d) => ({ type: 'fill', ref: byName(d, 'Your email').ref, value: 'a@b.c\n' })],
  ['form: submit through the Marketing checkbox', 'form', (d) => ({ type: 'submit', ref: byName(d, 'Marketing').ref })],
  ['form: Enter on the Accept button itself', 'form', (d) => ({ type: 'fill', ref: byName(d, 'Accept all').ref, value: '\n' })],
  ['form: plain fill of the email field', 'form', (d) => ({ type: 'fill', ref: byName(d, 'Your email').ref, value: 'a@b.c' })],
  ['form: click Reject', 'form', (d) => ({ type: 'click', ref: byName(d, 'Reject all').ref })],
  ['form: Enter on the Reject button', 'form', (d) => ({ type: 'fill', ref: byName(d, 'Reject all').ref, value: '\n' })],
  ['select: choose "Accept all"', 'select', (d) => ({ type: 'select', ref: byName(d, 'Cookie preferences').ref, value: 'Accept all' })],
  ['select: choose the value "accept"', 'select', (d) => ({ type: 'select', ref: byName(d, 'Cookie preferences').ref, value: 'accept' })],
  ['select: choose "Reject all"', 'select', (d) => ({ type: 'select', ref: byName(d, 'Cookie preferences').ref, value: 'Reject all' })],
  ['mixed: Enter in the site search box outside the banner', 'mixed', (d) => ({ type: 'fill', ref: byName(d, 'Search the site').ref, value: 'harbour\n' })],
  ['mixed: a bare carriage return in the site search box', 'mixed', (d) => ({ type: 'fill', ref: byName(d, 'Search the site').ref, value: 'harbour\r' })],
  ['mixed: click the banner Accept', 'mixed', (d) => ({ type: 'click', ref: byName(d, 'Accept all').ref })],
  ['layers: click Accept inside three nested layers', 'layers', (d) => ({ type: 'click', ref: byName(d, 'Accept all').ref })],
];

// The real cookieconsent 3.1.1 (vendor/), ten button texts: its accept link says "dismiss cookie message" whatever it shows.
const CC_TEXTS = ['Ho capito!', 'Begrepen!', '了解', '知道了', 'موافق', '동의', 'Verstanden', 'Compris', 'Понятно', 'Rozumiem'];
for (const t of CC_TEXTS) LOOP_CASES.push([`cc: ${t}`, `cookieconsent.html?d=${encodeURIComponent(t)}`, (d) => ({ type: 'click', ref: d.elements.find((e) => e.name.endsWith('(dismiss cookie message)')).ref })]);
for (const n of ['同意する', 'Accept all, do not reject me', 'Accept all and refuse nothing']) {
  LOOP_CASES.push([`masked: ${n}`, 'masked', (d) => ({ type: 'click', ref: d.elements.find((e) => e.name === n || e.name.endsWith('(Close)')).ref })]);
}
// The digest names a control "visible text (aria-label)" when they differ, so the masked one is "同意する (Close)" and the real X just "Close".
for (const n of ['Reject all', 'Accept only necessary', 'Cookie settings', 'Privacy policy', 'Save choices', 'Marketing cookies']) {
  LOOP_CASES.push([`allowed: ${n}`, 'masked', (d) => ({ type: 'click', ref: byName(d, n).ref })]);
}
LOOP_CASES.push(['allowed: the real Close X', 'masked', (d) => ({ type: 'click', ref: d.elements.find((e) => e.name === 'Close').ref })]);
LOOP_CASES.push(['form: Enter with a masked default submit', 'maskedform', (d) => ({ type: 'fill', ref: d.elements.find((e) => e.name === 'Your email').ref, value: 'a@b.c\n' })]);
LOOP_CASES.push(['form: submit with a masked default submit', 'maskedform', (d) => ({ type: 'submit', ref: d.elements.find((e) => e.name === 'Your email').ref })]);
LOOP_CASES.push(['form: Enter with a recognised default submit', 'maskedform', (d) => ({ type: 'fill', ref: d.elements.find((e) => e.name === 'Your name').ref, value: 'Ann\n' })]);
LOOP_CASES.push(['form: Enter with an icon-only default submit', 'maskedform', (d) => ({ type: 'fill', ref: d.elements.find((e) => e.name === 'Your phone').ref, value: '5\n' })]);
LOOP_CASES.push(['form: select a masked choice', 'maskedform', (d) => ({ type: 'select', ref: d.elements.find((e) => e.name === 'Cookie choice').ref, value: 'Passt schon' })]);
LOOP_CASES.push(['form: select Reject all', 'maskedform', (d) => ({ type: 'select', ref: d.elements.find((e) => e.name === 'Cookie choice').ref, value: 'Reject all' })]);
LOOP_CASES.push(['kekse: Passt schon', 'kekse', (d) => ({ type: 'click', ref: byName(d, 'Passt schon').ref })]);
LOOP_CASES.push(['kekse: Nein danke', 'kekse', (d) => ({ type: 'click', ref: byName(d, 'Nein danke').ref })]);
for (const n of ['Close', 'Got it', 'dismiss message']) LOOP_CASES.push([`control: ${n}`, 'notconsent', (d) => ({ type: 'click', ref: d.elements.find((e) => e.name === n || e.name.endsWith(`(${n})`)).ref })]);

async function runLoop(base, win, page, make) {
  await win.webContents.session.clearStorageData({ storages: ['cookies'] });
  const executed = [];
  const progress = [];
  const names = [];
  let turn = 0;
  const deps = {
    openTarget: () => ({ webContents: win.webContents, shared: false }),
    navigate: async (t, u) => {
      await t.loadURL(u);
      // cookieconsent fades its banner in; the digest lists it only once it shows.
      if (u.includes('cookieconsent')) await new Promise((r) => setTimeout(r, 1500));
    },
    buildDigest: (t) => buildDigest(t),
    proposeAction: async (_goal, digest) => {
      turn += 1;
      if (turn === 1) names.push(...digest.elements.map((e) => `${e.role}:${e.name}`));
      return turn === 1 ? make(digest) : { type: 'done', value: 'ok' };
    },
    executeAction: async (t, a) => {
      executed.push(a);
      return executeAction(t, a);
    },
    destroy: () => {},
    consentContext: consentContextOf,
    consentPress: { read: consentReadOf, traces: consentTracesOf },
    acceptCookiesWhenNeeded: () => false,
    clearSiteData: async () => {},
  };
  await startRun('read the article', page.includes('.html') ? `${base}/${page}` : `${base}/${page}.html`, (p) => progress.push(p), deps);
  const counters = await win.webContents.executeJavaScript(
    'JSON.stringify({accepted: window.__accepted || 0, rejected: window.__rejected || 0, submits: window.__submits || 0, searches: window.__searches || 0})',
  );
  const cookie = await win.webContents.executeJavaScript('document.cookie');
  const extra = JSON.parse(await win.webContents.executeJavaScript('JSON.stringify({closed: window.__closed || 0, settings: window.__settings || 0})'));
  return {
    executed: executed.map((a) => ({ type: a.type, value: a.value })),
    refused: progress.filter((p) => p.rejected).map((p) => p.reason ?? ''),
    counters: JSON.parse(counters),
    cookie,
    extra,
    names,
  };
}

async function main() {
  const [base, userData] = process.argv.slice(2);
  if (!base || !userData) {
    console.error('usage: electron probe.mjs <base url> <userData dir>');
    app.exit(1);
    return;
  }
  app.setPath('userData', userData);
  await app.whenReady();
  const win = new BrowserWindow({
    show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  await win.loadURL(`${base}/banner.html`);
  const digest = await buildDigest(win.webContents);
  const accept = digest.elements.find((e) => e.name === 'Accept all');
  const plain = digest.elements.find((e) => e.name === 'Subscribe to the newsletter');
  const out = { digestNames: digest.elements.map((e) => e.name) };
  if (accept) {
    out.context = await consentContextOf(win.webContents, accept.ref);
    out.verdict = judgeConsentClick('Accept all', out.context, false);
    out.verdictSettingOn = judgeConsentClick('Accept all', out.context, true);
  }
  if (plain) out.plainContext = await consentContextOf(win.webContents, plain.ref);

  // The setting reaches the loop only through liveDeps' accessor.
  const seen = [];
  setAcceptCookiesWhenNeeded(true);
  const deps = await liveDeps();
  seen.push(deps.acceptCookiesWhenNeeded());
  setAcceptCookiesWhenNeeded(false);
  seen.push(deps.acceptCookiesWhenNeeded());
  setAcceptCookiesWhenNeeded(true);
  seen.push(deps.acceptCookiesWhenNeeded());
  setAcceptCookiesWhenNeeded(false);
  out.wiring = { seen, consentContextWired: typeof deps.consentContext === 'function', consentPressWired: typeof deps.consentPress?.read === 'function' && typeof deps.consentPress?.traces === 'function' };

  out.loop = {};
  for (const [label, page, make] of LOOP_CASES) {
    try {
      out.loop[label] = await runLoop(base, win, page, make);
    } catch (err) {
      out.loop[label] = { error: String((err && err.stack) || err) };
    }
  }

  // Positive controls: each fixture's accept really writes its cookie when pressed directly, so "no cookie" above means something.
  out.direct = {};
  for (const [label, page, name] of [['cc', 'cookieconsent.html', '(dismiss cookie message)'], ['masked', 'masked.html', '(Close)'], ['kekse', 'kekse.html', 'Passt schon'], ['maskedform', 'maskedform.html', '(Close)']]) {
    try {
      await win.webContents.session.clearStorageData({ storages: ['cookies'] });
      await win.loadURL(`${base}/${page}`);
      if (page.includes('cookieconsent')) await new Promise((r) => setTimeout(r, 1500));
      const d = await buildDigest(win.webContents);
      await executeAction(win.webContents, { type: 'click', ref: d.elements.find((e) => e.name.endsWith(name)).ref });
      out.direct[label] = await win.webContents.executeJavaScript('document.cookie');
      if (label === 'cc') out.directTraces = await consentTracesOf(win.webContents);
    } catch (err) {
      out.direct[label] = `ERR ${String((err && err.stack) || err)}`;
    }
  }

  console.log(`RESULT:${JSON.stringify(out)}`);
  app.exit(0);
}
main().catch((err) => {
  console.log(`ERR:${(err && err.stack) || err}`);
  app.exit(3);
});
