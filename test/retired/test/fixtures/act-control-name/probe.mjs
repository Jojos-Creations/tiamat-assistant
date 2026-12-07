// Runs under the real Electron binary: the digest and the read of what a submit would press, on one page of image
// buttons, and where the pause's ring lands for each label in argv[3] (a JSON list), and our name for each control in argv[4] next to Chromium's, printed as one line. See test/act-control-name.test.ts.
import { app, BrowserWindow } from 'electron';
import { pathToFileURL as builtUrl } from 'node:url';
import { join as builtJoin } from 'node:path';
// The compiled electron/ this run's test built for it alone (ELECTRON_BUILD_DIR, set by test/support/electron-probe.ts).
const built = (file) => builtUrl(builtJoin(process.env.ELECTRON_BUILD_DIR, file)).href;
const { buildDigest } = await import(built('addons/assistant/main/electron/actuate.js'));
const { pressContextOf } = await import(built('addons/assistant/main/electron/actuate-press.js'));
const { focusScript } = await import(built('addons/assistant/main/electron/focus-script.js'));
const { CONTROL_NAME_FNS } = await import(built('addons/assistant/main/electron/control-name.js'));
const { PAUSE_RING } = await import(built('addons/assistant/main/electron/pause-ring.js'));

async function main() {
  await app.whenReady();
  app.on('window-all-closed', () => {});
  const win = new BrowserWindow({ show: false, width: 900, height: 900, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
  await win.loadURL(process.argv[2]);
  const digest = await buildDigest(win.webContents);
  const contexts = {};
  for (const e of digest.elements) if (e.role === 'textbox') contexts[e.name] = await pressContextOf(win.webContents, e.ref, 'submit');
  // What a click on each button reads, keyed by its ref: the pause judges a click by the control's other words too.
  const clicks = {};
  for (const e of digest.elements) if (e.role === 'button') clicks[e.ref] = await pressContextOf(win.webContents, e.ref, 'click');
  // The elements drawn with the ring, shadow roots included, as tag#id.
  const ringed = `(() => { const out = []; const walk = (root) => { for (const e of root.querySelectorAll('*')) { const cs = getComputedStyle(e); if (cs.outlineStyle !== 'none' && cs.outlineColor === 'rgb(251, 139, 92)') out.push(e.tagName.toLowerCase() + (e.id ? '#' + e.id : '')); if (e.shadowRoot) walk(e.shadowRoot); } }; walk(document); return out; })()`;
  const rings = {};
  for (const label of JSON.parse(process.argv[3] || '[]')) {
    const found = await win.webContents.executeJavaScript(focusScript(label, PAUSE_RING));
    rings[label] = found ? await win.webContents.executeJavaScript(ringed) : null;
  }
  // Chromium's own accessible name for each control (argv[4]: a JSON list of [key, JS expression for the element]), beside ours.
  const dbg = win.webContents.debugger;
  dbg.attach('1.3');
  await dbg.sendCommand('DOM.enable');
  await dbg.sendCommand('DOM.getDocument', { depth: -1, pierce: true });
  await dbg.sendCommand('Accessibility.enable');
  const names = {};
  for (const [key, expr] of JSON.parse(process.argv[4] || '[]')) {
    const ours = await win.webContents.executeJavaScript(`(() => { ${CONTROL_NAME_FNS} return accessibleName(${expr}); })()`);
    const { result } = await dbg.sendCommand('Runtime.evaluate', { expression: expr });
    const { nodeId } = await dbg.sendCommand('DOM.requestNode', { objectId: result.objectId });
    const { nodes } = await dbg.sendCommand('Accessibility.getPartialAXTree', { nodeId, fetchRelatives: false });
    names[key] = { ours, chromium: nodes[0]?.name?.value ?? null };
  }
  console.log('PROBE:' + JSON.stringify({ digest, contexts, clicks, rings, names }));
  app.exit(0);
}

main().catch((err) => {
  console.error('probe failed:', err);
  app.exit(1);
});
