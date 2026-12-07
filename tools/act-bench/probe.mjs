// Blind-spot probe: loads real pages in the acting loop's own hidden window, builds the real digest
// the model would get, and measures what the page shows that the digest leaves out. No model calls.
//
//   electron tools/act-bench/probe.mjs <sites.json> <out.jsonl>
//
// sites.json is a list of {id, url}. One JSON line per site goes to out.jsonl. Windows are never shown:
// show/focus are stubbed out, so a wall hand-off cannot bring one on screen either.
import { app, BrowserWindow } from 'electron';
import { readFileSync, appendFileSync } from 'node:fs';
import { exitWith, importDist } from '../dist-module.mjs';

const { buildDigest, openActuationWindow, onWallEvent } = await importDist('actuate.js').catch(exitWith);

for (const name of ['show', 'showInactive', 'focus', 'moveTop']) BrowserWindow.prototype[name] = () => {};

const [sitesFile, outFile] = process.argv.slice(2);

// What the page shows, counted the way a person would meet it. Each count is a class of thing the
// digest script does not look for; `samples` keeps a few names so a reader can judge the miss.
const TRUTH_SCRIPT = `(() => {
  const INTERACTIVE = 'a[href], button, input, select, textarea, [role="button"], [contenteditable="true"]';
  const WIDGET_ROLES = 'tab,checkbox,switch,menuitem,menuitemcheckbox,menuitemradio,option,link,radio,combobox,slider,treeitem,spinbutton,searchbox,textbox';
  const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
  const area = (el) => { const r = el.getBoundingClientRect(); return r.width * r.height; };
  const name = (el) => (el.getAttribute('aria-label') || el.textContent || el.getAttribute('title') || el.getAttribute('alt') || '').trim().replace(/\\s+/g, ' ').slice(0, 60);
  const out = { samples: {} };
  const sample = (key, el) => { (out.samples[key] ||= []); if (out.samples[key].length < 4) out.samples[key].push(name(el)); };
  const all = [];
  const walk = (root, inShadow, docs) => {
    for (const el of root.querySelectorAll('*')) {
      all.push({ el, inShadow });
      if (el.shadowRoot) walk(el.shadowRoot, true, docs);
      if (el.tagName === 'IFRAME') { let d = null; try { d = el.contentDocument; } catch {} if (d) { docs.push(d); walk(d, inShadow, docs); } }
    }
  };
  const docs = [];
  walk(document, false, docs);
  let shadowHosts = 0, shadowControls = 0, roleWidgets = 0, stateful = 0, closedDetails = 0, canvases = 0, bigSvgs = 0;
  let crossFrames = 0, crossFrameArea = 0, titleOnly = 0, imgNoAlt = 0, imgAltText = 0, selectsShowValue = 0, clickables = 0, videos = 0;
  for (const { el, inShadow } of all) {
    if (el.shadowRoot) shadowHosts++;
    if (!visible(el)) continue;
    const role = el.getAttribute('role');
    if (inShadow && el.matches(INTERACTIVE)) { shadowControls++; sample('shadowControls', el); }
    if (!inShadow && role && WIDGET_ROLES.split(',').includes(role) && !el.matches(INTERACTIVE)) { roleWidgets++; sample('roleWidgets', el); }
    if (el.matches('input[type=checkbox], input[type=radio]') || el.hasAttribute('aria-checked') || el.hasAttribute('aria-selected') || el.hasAttribute('aria-expanded') || el.hasAttribute('aria-pressed') || el.hasAttribute('aria-current')) { stateful++; sample('stateful', el); }
    if (el.tagName === 'DETAILS' && !el.open) { closedDetails++; sample('closedDetails', el.querySelector('summary') || el); }
    if (el.tagName === 'CANVAS' && area(el) > 10000) { canvases++; sample('canvases', el); }
    if (el.tagName === 'svg' && area(el) > 40000) { bigSvgs++; sample('bigSvgs', el); }
    if (el.tagName === 'VIDEO') videos++;
    if (el.tagName === 'IFRAME') { let d = null; try { d = el.contentDocument; } catch {} if (!d && area(el) > 2000) { crossFrames++; crossFrameArea += area(el); out.samples.crossFrames = (out.samples.crossFrames || []).slice(0, 3).concat([(el.src || '').slice(0, 80)]); } }
    const title = el.getAttribute('title');
    if (title && title.trim() && !(el.textContent || '').includes(title.trim()) && (el.textContent || '').trim()) { titleOnly++; sample('titleOnly', el); out.samples.titleOnly && (out.samples.titleOnly[out.samples.titleOnly.length - 1] += ' [title: ' + title.slice(0, 50) + ']'); }
    if (el.tagName === 'IMG' && area(el) > 15000) { if (!(el.getAttribute('alt') || '').trim()) { imgNoAlt++; out.samples.imgNoAlt = (out.samples.imgNoAlt || []).slice(0, 3).concat([(el.currentSrc || el.src || '').slice(-60)]); } else imgAltText++; }
    if (el.tagName === 'SELECT' && el.selectedOptions[0] && el.selectedOptions[0].text.trim() !== el.value) selectsShowValue++;
    if (!el.matches(INTERACTIVE) && !role && (el.hasAttribute('onclick') || (el.hasAttribute('tabindex') && el.getAttribute('tabindex') !== '-1')) && (el.textContent || '').trim()) { clickables++; sample('clickables', el); }
  }
  const frameText = docs.map((d) => (d.body ? d.body.innerText : '')).join(' ').replace(/\\s+/g, ' ').trim();
  const pageText = (document.body ? document.body.innerText : '').replace(/\\s+/g, ' ').trim();
  Object.assign(out, { shadowHosts, shadowControls, roleWidgets, stateful, closedDetails, canvases, bigSvgs, videos, crossFrames, crossFrameArea: Math.round(crossFrameArea), titleOnly, imgNoAlt, imgAltText, selectsShowValue, clickables,
    pageTextLen: pageText.length, sameOriginFrameTextLen: frameText.length, interactiveTotal: all.filter(({ el }) => el.matches(INTERACTIVE)).length });
  return JSON.stringify(out);
})()`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const withTimeout = (p, ms, what) => Promise.race([p, sleep(ms).then(() => { throw new Error(`${what} timed out after ${ms}ms`); })]);

// Not top-level await: Electron holds 'ready' until an ESM main module finishes evaluating.
async function main() {
  await app.whenReady();
  app.on('window-all-closed', () => {});
  const sites = JSON.parse(readFileSync(sitesFile, 'utf8'));
  let n = 0;
  for (const site of sites) {
    n += 1;
    const win = openActuationWindow(`probe-${Date.now()}-${n}`);
    const row = { id: site.id, url: site.url };
    try {
      await withTimeout(win.loadURL(site.url).catch(() => {}), 30000, 'load');
      await sleep(3000);
      const walls = [];
    const stop = onWallEvent((e) => walls.push(e.type + ':' + e.kind));
    const t0 = Date.now();
    let digest;
    try {
      digest = await withTimeout(buildDigest(win.webContents), 60000, 'digest');
    } finally {
      stop();
      row.digestMs = Date.now() - t0;
      if (walls.length) row.walls = walls;
    }
      const truth = JSON.parse(await withTimeout(win.webContents.mainFrame.executeJavaScript(TRUTH_SCRIPT, false), 20000, 'truth'));
      const roles = {};
      for (const e of digest.elements) roles[e.role] = (roles[e.role] || 0) + 1;
      // What the digest now says about charts, pictures and other origins' frames, to set beside the truth counts.
      const charts = digest.elements.filter((e) => e.role === 'chart');
      const images = digest.elements.filter((e) => e.role === 'image');
      const inFrames = digest.elements.filter((e) => e.frame);
      Object.assign(row, {
        digestCharts: charts.length, digestChartsWithData: charts.filter((e) => e.value).length,
        digestChartSamples: charts.slice(0, 3).map((e) => `${e.name.slice(0, 50)} :: ${(e.value || '').slice(0, 80)}`),
        digestImages: images.length, digestImageSamples: images.slice(0, 3).map((e) => e.name.slice(0, 60)),
        digestFrameElements: inFrames.length, digestFrames: [...new Set(inFrames.map((e) => e.frame))].slice(0, 5),
        framesTotal: win.webContents.mainFrame.framesInSubtree.length - 1,
      });
      Object.assign(row, { finalUrl: digest.url, title: digest.title, digestElements: digest.elements.length, digestRoles: roles,
        digestChars: JSON.stringify(digest).length, excerptLen: digest.excerpt.length, ...truth });
    } catch (err) {
      row.error = String(err && err.message ? err.message : err).slice(0, 200);
    }
    appendFileSync(outFile, JSON.stringify(row) + '\n');
    console.log(`${row.error ? 'ERR ' : 'ok  '} ${site.id}${row.error ? ' ' + row.error : ''}`);
    win.destroy();
  }
  app.exit(0);
}
main();
