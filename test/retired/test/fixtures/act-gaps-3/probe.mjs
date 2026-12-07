// Runs under the REAL Electron binary. One line of output per case, read by test/act-gaps-3-electron.test.ts:
//   IMAGES:   the pictures and charts buildDigest lists for images.html, with their names and `unlabelled`.
//   FRAMES:   what buildDigest lists from a benign and a hostile cross-origin frame.
//   LOOKCHART / LOOKIMG: captureLook on a canvas and an <img> below the fold of a hidden window, with pixels sampled.
//   LOOKSHADOW / LOOKFRAME: the same look on a picture inside an open shadow root and inside a same-origin iframe,
//             with an email and a second picture over its box; LOOKCOPY: the requested ref copied onto another picture.
//   LOOKCLOSED / LOOKSANDBOX: a closed component and a sandboxed frame over the box, which cannot be scanned.
//   LOOKCDP_*: a look with an email inside a closed shadow root (on a div; on a custom element with a light child; inside an open
//             root; inside a same-origin frame) and a collapsed select; LOOKCDPFORM: a picture and an input inside a closed root.
//   CDPDETACH / CDPSHARED / CDPATTACHFAIL / CDPSNAPFAIL / CDPEXTRA / CDPFRAME: the main-process read is released after a look, shares
//             a session already held, and fails closed when it cannot attach, a command fails, or a frame from another site overlaps.
//   LOOKLINE_* / LOOKPSEUDO_* / LOOKZW_* / LOOKPHONE_*: email and phone text split over flex/grid/float/table boxes, drawn from CSS content,
//             hiding a zero-width character or in a parenthesised or dotted shape, plain and inside a closed root (debugger pass alone).
//   LOOKLINK: which links the digest marks as a picture, and a look through a link that is just a picture.
//   LOOKERR:  refusals (frame ref, non-picture, unknown ref).
//   LOOKWALL: a page showing a challenge widget is refused.
//   HANGSHOT: the stuck-run screenshot on a page that never stops loading comes back instead of hanging.
import { app, BrowserWindow, nativeImage } from 'electron';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const base = process.argv[2];
const build = process.argv[3];
const load = (name) => import(pathToFileURL(path.join(build, 'addons', 'assistant', 'main', 'electron', name)).href);
// Not top-level await: Electron holds 'ready' until an ESM main module finishes evaluating.
let buildDigest, captureLook, captureAnnotatedScreenshot, captureRedactedCrop, buildScanScript, openCdpSession;

for (const name of ['show', 'showInactive', 'focus', 'moveTop']) BrowserWindow.prototype[name] = () => {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function openPage(file, { waitLoad = true } = {}) {
  const win = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
  const ready = new Promise((resolve) => win.webContents.once(waitLoad ? 'did-finish-load' : 'dom-ready', resolve));
  win.loadURL(`${base}/${file}`).catch(() => {});
  await Promise.race([ready, sleep(6000)]);
  await sleep(400);
  return win;
}

const pixel = (img, x, y) => {
  const { width, height } = img.getSize();
  const bmp = img.toBitmap();
  const i = (Math.min(height - 1, y) * width + Math.min(width - 1, x)) * 4;
  return [bmp[i + 2], bmp[i + 1], bmp[i]];
};

async function look(wc, digest, ref, points) {
  const r = await captureLook(wc, digest, ref);
  if (!r.ok) return { ok: false, error: r.error };
  const img = nativeImage.createFromBuffer(Buffer.from(r.base64, 'base64'));
  const size = img.getSize();
  const scale = size.width / 300;
  const out = { ok: true, size, name: r.name };
  for (const [key, [x, y]] of Object.entries(points)) out[key] = pixel(img, Math.round(x * scale), Math.round(y * scale));
  return out;
}

async function main() {
  await app.whenReady();
  ({ buildDigest } = await load('actuate.js'));
  ({ captureLook } = await load('look.js'));
  ({ captureAnnotatedScreenshot, captureRedactedCrop } = await load('screenshot-redact.js'));
  ({ buildScanScript } = await load('redact-scan-script.js'));
  ({ openCdpSession } = await load('cdp-redact.js'));
  app.on('window-all-closed', () => {});

  const images = await openPage('images.html');
  const d = await buildDigest(images.webContents);
  console.log('IMAGES:' + JSON.stringify(d.elements.filter((e) => e.role === 'image' || e.role === 'chart').map((e) => ({ name: e.name, role: e.role, unlabelled: e.unlabelled === true }))));
  console.log('LINKS:' + JSON.stringify(d.elements.filter((e) => e.role === 'link').map((e) => e.name)));
  images.destroy();

  const frames = await openPage('frames.html');
  await sleep(1200);
  const fd = await buildDigest(frames.webContents);
  console.log('FRAMES:' + JSON.stringify(fd.elements.map((e) => ({ ref: e.ref, name: e.name, frame: e.frame ?? null }))));
  frames.destroy();

  const lookPage = await openPage('look.html');
  const ld = await buildDigest(lookPage.webContents);
  const chart = ld.elements.find((e) => e.role === 'chart');
  const photo = ld.elements.find((e) => e.role === 'image');
  console.log('LOOKDIGEST:' + JSON.stringify({ chart: chart && { ref: chart.ref, unlabelled: chart.unlabelled === true }, photo: photo && { ref: photo.ref, unlabelled: photo.unlabelled === true } }));
  console.log('LOOKCHART:' + JSON.stringify(await look(lookPage.webContents, ld, chart.ref, { pii: [110, 22], body: [250, 170] })));
  console.log('LOOKIMG:' + JSON.stringify(await look(lookPage.webContents, ld, photo.ref, { centre: [150, 100], other: [240, 160] })));
  // The page copies the ref it saw in the digest onto another picture over the same box.
  const other = ld.elements.find((e) => e.name === 'Another picture');
  await lookPage.webContents.mainFrame.executeJavaScript(`document.getElementById('other').setAttribute('data-sb-ref', ${JSON.stringify(photo.ref)})`);
  console.log('LOOKCOPY:' + JSON.stringify({ ...(await look(lookPage.webContents, ld, photo.ref, { centre: [150, 100], decoy: [240, 160] })), otherListed: !!other }));
  const errs = {};
  const forged = { ...ld, elements: [...ld.elements, { ref: 'e200001', role: 'image', name: 'x', visible: true, enabled: true }, { ref: 'e9', role: 'button', name: 'Go', visible: true, enabled: true }] };
  errs.frameRef = (await captureLook(lookPage.webContents, forged, 'e200001')).error;
  errs.button = (await captureLook(lookPage.webContents, forged, 'e9')).error;
  errs.unknown = (await captureLook(lookPage.webContents, forged, 'e777')).error;
  console.log('LOOKERR:' + JSON.stringify(errs));
  lookPage.destroy();

  {
    const page = await openPage('look-link.html');
    const pd = await buildDigest(page.webContents);
    const links = pd.elements.filter((e) => e.role === 'link').map((e) => ({ name: e.name, picture: e.picture === true }));
    const thumb = pd.elements.find((e) => e.role === 'link' && e.picture === true);
    const looked = thumb ? await look(page.webContents, pd, thumb.ref, { centre: [150, 100], other: [240, 160] }) : { ok: false, error: 'no picture link' };
    console.log('LOOKLINK:' + JSON.stringify({ links, looked }));
    page.destroy();
  }

  // Inside an open shadow root and a same-origin frame (with border and padding): the digest lists these pictures.
  for (const [key, file] of [['LOOKSHADOW', 'look-shadow.html'], ['LOOKFRAME', 'look-frame.html']]) {
    const page = await openPage(file);
    await sleep(300);
    const pd = await buildDigest(page.webContents);
    const pic = pd.elements.find((e) => e.name === 'Photo of a sign');
    const points = { pii: [110, 22], other: [240, 160], centre: [150, 100], leftEdge: [2, 100], rightEdge: [297, 100] };
    console.log(key + ':' + JSON.stringify(pic ? await look(page.webContents, pd, pic.ref, points) : { ok: false, error: 'not in digest: ' + JSON.stringify(pd.elements.map((e) => e.name)) }));
    page.destroy();
  }

  // Something over the box that cannot be read: the look is refused.
  for (const [key, file] of [['LOOKCLOSED', 'look-closed.html'], ['LOOKSANDBOX', 'look-sandbox.html']]) {
    const page = await openPage(file);
    await sleep(300);
    const pd = await buildDigest(page.webContents);
    const pic = pd.elements.find((e) => e.name === 'Photo of a sign');
    console.log(key + ':' + JSON.stringify(pic ? await look(page.webContents, pd, pic.ref, { centre: [150, 100] }) : { ok: false, error: 'not in digest' }));
    page.destroy();
  }

  // Text a page script cannot place (closed shadow roots, a collapsed select): the main process reads the page through the
  // debugger, so the email comes back black. (A refusal would also be safe; none is expected, the look should be useful.)
  for (const [key, file] of [
    ['LOOKCDP_DIV', 'look-closed-div.html'],
    ['LOOKCDP_SLOTTED', 'look-closed-slotted.html'],
    ['LOOKCDP_INOPEN', 'look-closed-in-open.html'],
    ['LOOKCDP_INFRAME', 'look-closed-in-frame.html'],
    ['LOOKCDP_SELECT', 'look-select.html'],
    ['LOOKCDPFORM', 'look-closed-form.html'],
  ]) {
    const page = await openPage(file);
    await sleep(300);
    const pd = await buildDigest(page.webContents);
    const pic = pd.elements.find((e) => e.name === 'Photo of a sign' && e.role === 'image');
    const points = { pii: [110, 22], pii2: [14, 22], centre: [150, 100], other: [230, 150], input: [60, 162] };
    console.log(key + ':' + JSON.stringify(pic ? await look(page.webContents, pd, pic.ref, points) : { ok: false, error: 'not in digest: ' + JSON.stringify(pd.elements.map((e) => e.name)) }));
    if (key === 'LOOKCDP_DIV') console.log('CDPDETACH:' + JSON.stringify({ attachedAfter: page.webContents.debugger.isAttached() }));
    page.destroy();
  }

  {
    // Fail closed. A session already held (device emulation holds one on a panel) is shared and left attached.
    const page = await openPage('look-closed-div.html');
    await sleep(300);
    const pd = await buildDigest(page.webContents);
    const pic = pd.elements.find((e) => e.name === 'Photo of a sign' && e.role === 'image');
    const wc = page.webContents;
    const own = wc.debugger;
    own.attach('1.3');
    const shared = await look(wc, pd, pic.ref, { pii: [110, 22] });
    console.log('CDPSHARED:' + JSON.stringify({ ...shared, attachedAfter: own.isAttached() }));
    own.detach();

    const stub = (dbg) => Object.defineProperty(wc, 'debugger', { configurable: true, get: () => dbg });
    // Another client holds the debugger (or DevTools is open): attach throws.
    stub({ isAttached: () => false, attach() { throw new Error('Another debugger is already attached to the target.'); }, detach() {}, sendCommand: async () => ({}) });
    console.log('CDPATTACHFAIL:' + JSON.stringify(await look(wc, pd, pic.ref, { pii: [110, 22] })));
    // The snapshot fails.
    stub({ isAttached: () => false, attach() {}, detach() {}, sendCommand: async () => { throw new Error('boom'); } });
    console.log('CDPSNAPFAIL:' + JSON.stringify(await look(wc, pd, pic.ref, { pii: [110, 22] })));
    delete wc.debugger;

    // The shared pipeline refuses when the caller's own read fails or cannot read something over the crop.
    const crop = { x: 0, y: 0, width: 200, height: 100 };
    const none = { url: 'x', title: '', excerpt: '', elements: [] };
    const nothing = await captureRedactedCrop(wc, crop, none, undefined, async () => ({ rects: [], unscannable: [] }));
    const failed = await captureRedactedCrop(wc, crop, none, undefined, async () => null);
    const unread = await captureRedactedCrop(wc, crop, none, undefined, async () => ({ rects: [], unscannable: ['x'] }));
    console.log('CDPEXTRA:' + JSON.stringify({ controlOk: nothing !== null, failed: failed === null, unread: unread === null }));
    page.destroy();
  }

  // PII split across text nodes by markup, no single node matching: grouped by block, in plain DOM (both passes) and inside a
  // closed root (only the debugger pass can read it). The page scan alone is also run on the plain pages.
  for (const [key, file, points] of [
    ['LOOKSPLIT_EMAIL', 'look-split-email.html', { first: [20, 22], second: [100, 22] }],
    ['LOOKSPLIT_PHONE', 'look-split-phone.html', { first: [30, 22], second: [76, 22], third: [130, 22] }],
    ['LOOKSPLIT_CLOSED_EMAIL', 'look-split-closed-email.html', { first: [20, 22], second: [100, 22] }],
    ['LOOKSPLIT_CLOSED_PHONE', 'look-split-closed-phone.html', { first: [30, 22], second: [76, 22], third: [130, 22] }],
  ]) {
    const page = await openPage(file);
    await sleep(300);
    const pd = await buildDigest(page.webContents);
    const pic = pd.elements.find((e) => e.name === 'Photo of a sign' && e.role === 'image');
    console.log(key + ':' + JSON.stringify(pic ? await look(page.webContents, pd, pic.ref, { ...points, centre: [150, 100] }) : { ok: false, error: 'not in digest: ' + JSON.stringify(pd.elements.map((e) => e.name)) }));
    if (key === 'LOOKSPLIT_EMAIL' || key === 'LOOKSPLIT_PHONE') {
      // The page scan on its own (no debugger pass): what it would black out, over the whole page.
      const scan = JSON.parse(await page.webContents.mainFrame.executeJavaScript(buildScanScript({ x: 0, y: 0, width: 5000, height: 5000 })));
      console.log(key + '_PAGESCAN:' + JSON.stringify({ groupMatches: scan.matches.filter((m) => m.kind === 'group').length, rects: scan.matches.flatMap((m) => m.rects).length }));
    }
    page.destroy();
  }

  // Text a pattern run over single text nodes misses: split across block-level siblings on one line (flex, grid, float, table),
  // drawn from CSS content, hidden behind zero-width characters, or in a phone shape with parentheses or dots. The *_CLOSED_*
  // pages are readable only by the debugger pass, so they test it alone. Points are at the top of the highlighted box (yellow
  // unless a black rectangle covers it), left to right across the text.
  for (const [key, file, points] of [
    ['LOOKLINE_FLEX_EMAIL', 'look-flex-email.html', { first: [20, 12], second: [100, 12] }],
    ['LOOKLINE_FLEX_CLOSED_EMAIL', 'look-flex-closed-email.html', { first: [20, 12], second: [100, 12] }],
    ['LOOKLINE_GRID_PHONE', 'look-grid-phone.html', { first: [28, 12], second: [64, 12], third: [106, 12] }],
    ['LOOKLINE_FLOAT_EMAIL', 'look-float-email.html', { first: [20, 12], second: [100, 12] }],
    ['LOOKLINE_TABLE_EMAIL', 'look-table-email.html', { first: [20, 12], second: [100, 12] }],
    ['LOOKPSEUDO_EMAIL', 'look-pseudo-email.html', { beforeStart: [20, 12], beforeEnd: [200, 12], afterStart: [20, 52], afterEnd: [200, 52] }],
    ['LOOKPSEUDO_CLOSED_EMAIL', 'look-pseudo-closed-email.html', { first: [20, 12], second: [200, 12] }],
    ['LOOKZW_EMAIL', 'look-zw-email.html', { first: [20, 12], second: [200, 12] }],
    ['LOOKZW_CLOSED_EMAIL', 'look-zw-closed-email.html', { first: [20, 12], second: [200, 12] }],
    ['LOOKZW_CLOSED_PHONE', 'look-zw-closed-phone.html', { first: [20, 12], second: [100, 12] }],
    ['LOOKBIDI_EMAIL', 'look-bidi-email.html', { first: [20, 12], second: [200, 12] }],
    ['LOOKBIDI_CLOSED_EMAIL', 'look-bidi-closed-email.html', { first: [20, 12], second: [200, 12] }],
    ['LOOKNEWLINE_EMAIL', 'look-newline-email.html', { first: [20, 12], second: [20, 36] }],
    ['LOOKVS_PHONE', 'look-vs-phone.html', { first: [20, 12], second: [100, 12] }],
    ['LOOKPHONE_SHAPES', 'look-phone-shapes.html', { paren1: [20, 12], paren2: [150, 12], dot1: [20, 52], dot2: [130, 52], price1: [20, 92], price2: [150, 92] }],
    ['LOOKPHONE_SHAPES_CLOSED', 'look-phone-shapes-closed.html', { paren1: [20, 12], paren2: [150, 12], dot1: [20, 52], dot2: [130, 52], price1: [20, 92], price2: [150, 92] }],
  ]) {
    const page = await openPage(file);
    await sleep(300);
    const pd = await buildDigest(page.webContents);
    const pic = pd.elements.find((e) => e.name === 'Photo of a sign' && e.role === 'image');
    console.log(key + ':' + JSON.stringify(pic ? await look(page.webContents, pd, pic.ref, { ...points, centre: [150, 150] }) : { ok: false, error: 'not in digest: ' + JSON.stringify(pd.elements.map((e) => e.name)) }));
    if (key === 'LOOKZW_EMAIL' || key === 'LOOKPHONE_SHAPES' || key === 'LOOKBIDI_EMAIL' || key === 'LOOKVS_PHONE' || key === 'LOOKNEWLINE_EMAIL') {
      // The page scan on its own (no debugger pass): what kinds it would black out, over the whole page.
      const scan = JSON.parse(await page.webContents.mainFrame.executeJavaScript(buildScanScript({ x: 0, y: 0, width: 5000, height: 5000 })));
      const count = (kind) => scan.matches.filter((m) => m.kind === kind).length;
      console.log(key + '_PAGESCAN:' + JSON.stringify({ email: count('email'), digits: count('digits') }));
    }
    page.destroy();
  }

  {
    // A frame from another site lives in another process: the snapshot does not hold it, so it overlapping the crop is unscannable.
    const page = await openPage('look-crosssite.html');
    await sleep(1200);
    const session = openCdpSession(page.webContents);
    const scan = session ? await session.scan({ x: 0, y: 0, width: 300, height: 200 }) : null;
    const away = session ? await session.scan({ x: 400, y: 300, width: 100, height: 100 }) : null;
    session?.close();
    console.log('CDPFRAME:' + JSON.stringify({ attached: !!session, overlapping: scan && scan.unscannable, away: away && away.unscannable }));
    page.destroy();
  }

  const wall = await openPage('awswaf.html');
  const wallDigest = { url: 'x', title: '', excerpt: '', elements: [{ ref: 'e1', role: 'image', name: 'x', visible: true, enabled: true }] };
  console.log('LOOKWALL:' + JSON.stringify(await captureLook(wall.webContents, wallDigest, 'e1')));
  wall.destroy();

  const hang = await openPage('hang.html', { waitLoad: false });
  await sleep(500);
  const loading = hang.webContents.isLoading();
  const outcome = await Promise.race([
    captureAnnotatedScreenshot(hang.webContents, { url: 'x', title: '', excerpt: '', elements: [] }).then((r) => ({ returned: true, gotImage: r !== null })),
    sleep(10000).then(() => ({ returned: false })),
  ]);
  console.log('HANGSHOT:' + JSON.stringify({ loading, ...outcome }));
  hang.destroy();
  app.exit(0);
}

main().catch((err) => {
  console.error('probe failed:', err);
  app.exit(1);
});
