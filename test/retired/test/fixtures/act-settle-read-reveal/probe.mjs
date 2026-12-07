// Runs under the REAL Electron binary: the compiled executeAction / buildDigest against local fixtures for the
// settle, read and reveal handling. One `LABEL:json` line per case. See test/act-settle-read-reveal.test.ts.
import { app, BrowserWindow } from 'electron';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL as builtUrl } from 'node:url';
import { join as builtJoin } from 'node:path';
// The compiled electron/ this run's test built for it alone (ELECTRON_BUILD_DIR, set by test/support/electron-probe.ts).
const built = (file) => builtUrl(builtJoin(process.env.ELECTRON_BUILD_DIR, file)).href;
await (await import(builtUrl(builtJoin(process.cwd(), 'test/support/lent-library.mjs')).href)).lendBuilt(process.env.ELECTRON_BUILD_DIR);
const { buildDigest, executeAction } = await import(built('addons/assistant/main/electron/actuate.js'));
const { captureRedactedCrop } = await import(built('addons/assistant/main/electron/screenshot-redact.js'));

for (const name of ['show', 'showInactive', 'focus', 'moveTop']) BrowserWindow.prototype[name] = () => {};
app.setPath('userData', mkdtempSync(join(tmpdir(), 'sb-settle-read-reveal-')));

const base = process.argv[2];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = (label, value) => console.log(`${label}:${JSON.stringify(value)}`);
const open = async (path) => {
  const win = new BrowserWindow({ show: false, width: 390, height: 700, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
  await win.loadURL(`${base}/${path}`);
  return win;
};
const attempt = async (fn) => {
  try {
    return { ok: true, value: await fn() };
  } catch (err) {
    return { ok: false, err: String(err.message) };
  }
};
const named = (d, name, role) => d.elements.find((e) => e.name === name && (!role || e.role === role));

async function main() {
  await app.whenReady();
  app.on('window-all-closed', () => {});

  // 1. A click whose script navigates a beat later: the next read must be of the page that was navigated to.
  // The page's timer (420 ms) sits inside the settle window on purpose: past the 250 ms quiet period that would end a settle
  // with no floor, and well before the 550 ms floor ends. A machine so loaded that the timer itself fires late (more than 100 ms
  // after it was due, which the page reports in the URL it navigates to) says nothing about the settle, so that case is run
  // again, up to 3 times; a settle that does not wait fails every time.
  let win;
  let wc;
  let d;
  let after;
  let latenav;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    win = await open('late-nav.html');
    wc = win.webContents;
    d = await buildDigest(wc);
    await executeAction(wc, { type: 'click', ref: named(d, 'Continue').ref });
    after = await buildDigest(wc);
    const lagParam = new URL(wc.getURL()).searchParams.get('lag');
    const lag = lagParam === null ? NaN : Number(lagParam);
    latenav = { url: wc.getURL().split('?')[0], loading: wc.isLoading(), title: after.title, attempts: attempt, lag };
    win.destroy();
    if (latenav.title === 'Next page' || latenav.lag <= 100) break;
  }
  out('LATENAV', latenav);

  // 1b. A click that changes the page where it stands, a beat later: an input attached 450 ms after the click.
  win = await open('late-field.html');
  wc = win.webContents;
  d = await buildDigest(wc);
  await executeAction(wc, { type: 'click', ref: named(d, 'Search').ref });
  after = await buildDigest(wc);
  out('LATEFIELD', { names: after.elements.map((e) => `${e.role}:${e.name}:${e.visible ? 'V' : 'h'}`) });
  win.destroy();

  // 1c. Enter after the text: fill with a trailing newline submits the form, and the next read is the page it went to.
  win = await open('enter.html');
  wc = win.webContents;
  d = await buildDigest(wc);
  await executeAction(wc, { type: 'fill', ref: named(d, 'Search box').ref, value: 'sourdough\n' });
  after = await buildDigest(wc);
  out('ENTER', { url: wc.getURL(), title: after.title });
  win.destroy();

  // 2. Reading a section by heading, and the outline that lists the headings.
  win = await open('headings.html');
  wc = win.webContents;
  d = await buildDigest(wc);
  const sec = await attempt(() => executeAction(wc, { type: 'read', value: 'keepalive' }));
  const miss = await attempt(() => executeAction(wc, { type: 'read', value: 'No such heading' }));
  const top = await attempt(() => executeAction(wc, { type: 'read', value: 'Parameters' }));
  out('READ', { outline: d.outline, excerptHasAnswer: d.excerpt.includes('64 KiB'), sec, miss, top });
  win.destroy();

  // 3. A long page: a field drawn at the top of the screen but last in the document is still listed.
  win = await open('overlay-input.html');
  d = await buildDigest(win.webContents);
  out('OVERLAYINPUT', { count: d.elements.length, box: named(d, 'Search the site') ?? null });
  win.destroy();

  // 6. A search box hidden by a collapsed section says what opens it.
  win = await open('reveal.html');
  wc = win.webContents;
  d = await buildDigest(wc);
  const hiddenBox = named(d, 'Search places');
  const opener = hiddenBox?.reveal ? /ref (e\d+)/.exec(hiddenBox.reveal)?.[1] : undefined;
  let boxAfter = null;
  if (opener) {
    // A hidden window under load can drop the first real mouse event: warm the input path up, and click again once when the
    // click raised no error and the box is still hidden. A click that throws is never retried.
    wc.sendInputEvent({ type: 'mouseMove', x: 1, y: 1 });
    await sleep(50);
    await executeAction(wc, { type: 'click', ref: opener });
    let d2 = await buildDigest(wc);
    if (!named(d2, 'Search places')?.visible) {
      await executeAction(wc, { type: 'click', ref: opener });
      d2 = await buildDigest(wc);
    }
    boxAfter = named(d2, 'Search places') ?? null;
  }
  out('REVEAL', { hiddenBox, opener: opener ?? null, openerListed: opener ? d.elements.some((e) => e.ref === opener) : false, boxAfter });
  win.destroy();

  // 4. A select: chosen by its visible text; a page that only reads it on submit is told so; one that reacts is not.
  win = await open('select-form.html');
  wc = win.webContents;
  d = await buildDigest(wc);
  const sel = d.elements.find((e) => e.role === 'select');
  const note = await attempt(() => executeAction(wc, { type: 'select', ref: sel.ref, value: 'Submission date (newest first)' }));
  const chosen = await wc.executeJavaScript(`document.getElementById('o').value`);
  const bad = await attempt(() => executeAction(wc, { type: 'select', ref: sel.ref, value: 'Relevance' }));
  const submitRef = /click ref (e\d+)/.exec(note.value ?? '')?.[1];
  let sorted = null;
  if (submitRef) {
    await executeAction(wc, { type: 'click', ref: submitRef });
    sorted = { url: wc.getURL() };
  }
  out('SELECT', { note, chosen, bad, submitRef: submitRef ?? null, sorted });
  win.destroy();
  win = await open('select-listener.html');
  wc = win.webContents;
  d = await buildDigest(wc);
  const sel2 = d.elements.find((e) => e.role === 'select');
  const note2 = await attempt(() => executeAction(wc, { type: 'select', ref: sel2.ref, value: 'Beta' }));
  out('SELECTLISTENER', { note: note2, title: wc.getTitle() });
  win.destroy();

  // 9. Page-controlled text is bounded in the main process: a page that replaces JSON.stringify, a huge option, a huge heading.
  win = await open('hostile-read.html');
  wc = win.webContents;
  d = await buildDigest(wc);
  const hostile = await attempt(() => executeAction(wc, { type: 'read', value: 'Hostile' }));
  out('HOSTILEREAD', { hostile, length: hostile.ok ? (hostile.value ?? '').length : hostile.err.length });
  win.destroy();
  win = await open('big-heading.html');
  wc = win.webContents;
  d = await buildDigest(wc);
  const bigHeading = await attempt(() => executeAction(wc, { type: 'read', value: 'Heading words' }));
  out('BIGHEADING', { length: bigHeading.ok ? (bigHeading.value ?? '').length : bigHeading.err.length, ok: bigHeading.ok });
  win.destroy();
  win = await open('big-option.html');
  wc = win.webContents;
  d = await buildDigest(wc);
  const selBig = d.elements.find((e) => e.role === 'select');
  const bigPick = await attempt(() => executeAction(wc, { type: 'select', ref: selBig.ref, value: 'Long option text' }));
  const bigMiss = await attempt(() => executeAction(wc, { type: 'select', ref: selBig.ref, value: 'Nothing like it' }));
  out('BIGOPTION', { pickOk: bigPick.ok, pickLength: bigPick.ok ? (bigPick.value ?? '').length : bigPick.err.length, missLength: bigMiss.ok ? 0 : bigMiss.err.length, missErr: bigMiss.ok ? '' : bigMiss.err.slice(0, 200) });
  win.destroy();

  // 8. A banner that shares a fixed shell with the target covers it, whatever its position and z-index.
  for (const [label, path] of [['COVERAUTO', 'cover-auto.html'], ['COVERREL', 'cover-rel.html']]) {
    win = await open(path);
    wc = win.webContents;
    d = await buildDigest(wc);
    const r = await attempt(() => executeAction(wc, { type: 'click', ref: named(d, 'Target').ref }));
    await sleep(100);
    out(label, { r, title: wc.getTitle() });
    win.destroy();
  }

  // 5. A capture that comes back black is refused with a clear error.
  win = await open('black.html');
  wc = win.webContents;
  d = await buildDigest(wc).catch(() => ({ url: '', title: '', excerpt: '', elements: [] }));
  const black = await attempt(() => captureRedactedCrop(wc, { x: 0, y: 0, width: 200, height: 200 }, d));
  out('BLACK', black);
  win.destroy();
  app.exit(0);
}

main().catch((err) => {
  console.error('probe failed:', err);
  app.exit(1);
});
