// Runs under the REAL Electron binary. Drives the real, compiled buildDigest / executeAction against local fixtures for
// stress-test fix PR A (a submit that clicks the form's own button; which controls of a cookie layer are offered as the closer),
// printing one `LABEL:json` line per case. See test/act-stressfix-a.test.ts.
import { app, BrowserWindow } from 'electron';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const built = (file) => pathToFileURL(join(process.env.ELECTRON_BUILD_DIR, file)).href;
await (await import(pathToFileURL(join(process.cwd(), 'test/support/lent-library.mjs')).href)).lendBuilt(process.env.ELECTRON_BUILD_DIR);
const { buildDigest, executeAction } = await import(built('addons/assistant/main/electron/actuate.js'));
const { pressContextOf } = await import(built('addons/assistant/main/electron/actuate-press.js'));
const { judgeStep } = await import(built('addons/assistant/act/pay-step.js'));
const { stepPause } = await import(built('addons/assistant/main/electron/act-step-pause.js'));

for (const name of ['show', 'showInactive', 'focus', 'moveTop']) BrowserWindow.prototype[name] = () => {};
app.setPath('userData', mkdtempSync(join(tmpdir(), 'sb-stressfix-a-')));

const base = process.argv[2];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = (label, value) => console.log(`${label}:${JSON.stringify(value)}`);
const open = async (path) => {
  const win = new BrowserWindow({ show: false, width: 390, height: 700, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
  await win.loadURL(`${base}/${path}`);
  await sleep(300);
  return win;
};
const attempt = async (fn) => {
  try {
    return { err: null, remark: (await fn()) ?? null };
  } catch (err) {
    return { err: String(err.message), remark: null };
  }
};

async function main() {
  await app.whenReady();
  app.on('window-all-closed', () => {});

  // A form whose submit button has its own click handler (and whose plain submit would reload the page with `?q=`).
  for (const [label, path, buttonName] of [['SUBMIT_HANDLER', 'form-button-handler.html', 'Submit'], ['SUBMIT_SECOND', 'form-second-button.html', 'Send']]) {
    const win = await open(path);
    const wc = win.webContents;
    const d = await buildDigest(wc);
    const field = d.elements.find((e) => e.role === 'textbox');
    await executeAction(wc, { type: 'fill', ref: field.ref, value: 'Ada Lovelace' });
    const res = await attempt(() => executeAction(wc, { type: 'submit', ref: field.ref }));
    await sleep(300);
    const after = await wc.executeJavaScript(`JSON.stringify({ out: document.getElementById('out').textContent, search: location.search, button: window.__button ?? null })`);
    out(label, { ...res, buttonName, ...JSON.parse(after) });
    win.destroy();
  }
  // A button with its own formaction: the guards judged the submit by the form's address, so the form is submitted by itself.
  {
    const win = await open('form-button-formaction.html');
    const wc = win.webContents;
    const d = await buildDigest(wc);
    const field = d.elements.find((e) => e.role === 'textbox');
    await executeAction(wc, { type: 'fill', ref: field.ref, value: 'Ada' });
    const res = await attempt(() => executeAction(wc, { type: 'submit', ref: field.ref }));
    await sleep(300);
    out('SUBMIT_FORMACTION', { ...res, path: await wc.executeJavaScript('location.pathname'), search: await wc.executeJavaScript('location.search') });
    win.destroy();
  }
  // A form with no submit button at all: the form is still submitted (requestSubmit), which fires its submit event.
  {
    const win = await open('form-no-button.html');
    const wc = win.webContents;
    const d = await buildDigest(wc);
    const field = d.elements.find((e) => e.role === 'textbox');
    await executeAction(wc, { type: 'fill', ref: field.ref, value: 'Ada' });
    const res = await attempt(() => executeAction(wc, { type: 'submit', ref: field.ref }));
    await sleep(300);
    out('SUBMIT_NOBUTTON', { ...res, out: await wc.executeJavaScript(`document.getElementById('out').textContent`) });
    win.destroy();
  }

  // Banners laid over the Search button: what a click on it does.
  for (const [label, path] of [
    ['BANNER_ACCEPT_ONLY', 'banner-accept-only.html'],
    ['BANNER_ACCEPT_SETTINGS', 'banner-accept-settings.html'],
    ['BANNER_WITH_REJECT', 'banner-with-reject.html'],
    ['BANNER_PASSWORD', 'banner-password.html'],
    ['BANNER_CAPTCHA', 'banner-captcha.html'],
    ['BANNER_CHALLENGE', 'banner-challenge.html'],
    ['MODAL_NOT_CONSENT', 'modal-not-consent.html'],
    ['OVERLAY_LOGIN', 'overlay-login.html'],
  ]) {
    const win = await open(path);
    const wc = win.webContents;
    // A page showing a captcha or challenge makes buildDigest wait for the person; the click needs only a ref on the target.
    let ref = 'e1';
    if (!/CAPTCHA|CHALLENGE/.test(label)) {
      const d = await buildDigest(wc);
      ref = d.elements.find((e) => e.name === 'Search').ref;
    } else {
      await wc.executeJavaScript(`document.getElementById('target').setAttribute('data-sb-ref', 'e1')`);
    }
    const res = await attempt(() => executeAction(wc, { type: 'click', ref }));
    await sleep(200);
    const state = await wc.executeJavaScript(`JSON.stringify({
      layerShown: getComputedStyle(document.getElementById('layer')).display !== 'none',
      target: window.__target, accept: window.__accept, cookie: document.cookie })`);
    out(label, { ...res, ...JSON.parse(state) });
    win.destroy();
  }
  // Controls in consent layers: what a click on Search says, and whether anything was clicked.
  const cases = JSON.parse(readFileSync(new URL('./consent-cases.json', import.meta.url), 'utf8'));
  for (const name of ['cc-dismiss', 'cc-close-accept', 'cc-real', 'sounds-good', 'fine-by-me', 'zgadzam', 'prinyat', 'kabul', 'decline-with-accept', 'x-close', 'es-reject', 'ru-close', ...cases.accepts, ...cases.closers]) {
    const win = await open(`${name}.html`);
    const wc = win.webContents;
    const d = await buildDigest(wc);
    const ref = d.elements.find((e) => e.name === 'Search').ref;
    const res = await attempt(() => executeAction(wc, { type: 'click', ref }));
    await sleep(200);
    const state = await wc.executeJavaScript(`JSON.stringify({
      layerShown: getComputedStyle(document.getElementById('layer')).display !== 'none',
      target: window.__target, accept: window.__accept, cookie: document.cookie })`);
    out('CONSENT_' + name, { ...res, ...JSON.parse(state) });
    win.destroy();
  }
  // A submit: the button the pay/delete/send guard judged is the button the click lands on.
  for (const name of ['submit-hidden-first', 'submit-image-first']) {
    const win = await open(`${name}.html`);
    const wc = win.webContents;
    const d = await buildDigest(wc);
    const field = d.elements.find((e) => e.role === 'textbox');
    await executeAction(wc, { type: 'fill', ref: field.ref, value: 'bye' });
    const d2 = await buildDigest(wc);
    const ctx = await pressContextOf(wc, field.ref, 'submit');
    const verdict = judgeStep({ type: 'submit', ref: field.ref }, { url: wc.getURL(), title: d2.title, excerpt: d2.excerpt, elements: d2.elements }, ctx);
    const res = await attempt(() => executeAction(wc, { type: 'submit', ref: field.ref }));
    await sleep(400);
    const state = await wc.executeJavaScript(`JSON.stringify({ b2: window.__b2 ?? 0, out: document.getElementById('out')?.textContent ?? null, search: location.search })`);
    out('GUARD_' + name, { judgedButton: ctx.button, verdictKind: verdict?.kind ?? null, ...res, ...JSON.parse(state) });
    win.destroy();
  }
  // A real Enter is carried out by the browser's default button (first submit in tree order, hidden or not). The fill that ends in
  // Enter goes through the run's own pause, with the real press reader, and the person is asked about it.
  for (const name of ['enter-hidden-delete-first', 'enter-hidden-order-first']) {
    const win = await open(`${name}.html`);
    const wc = win.webContents;
    const d = await buildDigest(wc);
    const field = d.elements.find((e) => e.role === 'textbox');
    const asked = [];
    const pause = stepPause({
      deps: { buildDigest, pressContext: pressContextOf, askPerson: async (ask) => { asked.push({ kind: ask.kind, control: ask.control }); return 'stop'; } },
      target: wc,
      signal: new AbortController().signal,
      deadline: Date.now() + 60_000,
    });
    const held = await pause({ type: 'fill', ref: field.ref, value: 'bye\n' }, d);
    const ctx = await pressContextOf(wc, field.ref, 'enter');
    // Control: with no pause in the way, the same Enter really does press the hidden first button.
    await executeAction(wc, { type: 'fill', ref: field.ref, value: 'bye\n' });
    await sleep(700);
    out('ENTER_' + name, { held: held.kind, asked, judgedButton: ctx.button, search: await wc.executeJavaScript('location.search') });
    win.destroy();
  }
  app.exit(0);
}

main().catch((err) => {
  console.error('probe failed:', err);
  app.exit(1);
});
