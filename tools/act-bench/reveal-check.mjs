// Re-checks the crawl's tasks without a model: loads each task's page in the acting loop's hidden window, opens the
// same control the crawl opened, and reports whether the digest the model would get next shows the opened text.
// It measures page-reading fixes against tasks-crawl.json's inDigestAfter misses.
//
//   electron tools/act-bench/reveal-check.mjs <tasks.json> <out.jsonl> [--missed] [--ids a,b,c]
//
// --missed keeps only the tasks the crawl recorded as unread after the click. Windows are never shown.
import { app, BrowserWindow } from 'electron';
import { readFileSync, appendFileSync, writeFileSync } from 'node:fs';
import { exitWith, importDist } from '../dist-module.mjs';

const { buildDigest, markShownBeforeAction, openActuationWindow } = await importDist('actuate.js').catch(exitWith);
import { FIND_SCRIPT, openScript } from './hidden.mjs';

for (const name of ['show', 'showInactive', 'focus', 'moveTop']) BrowserWindow.prototype[name] = () => {};

const [tasksFile, outFile] = process.argv.slice(2);
const arg = (flag) => (process.argv.includes(flag) ? process.argv[process.argv.indexOf(flag) + 1] : null);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const withTimeout = (p, ms, what) => Promise.race([p, sleep(ms).then(() => { throw new Error(`${what} timed out after ${ms}ms`); })]);
const norm = (s) => s.toLowerCase().replace(/\s+/g, ' ');

// Where the opened text sits: its offset in the page's rendered text, the viewport's scroll, and whether the opened
// target is pinned (fixed or sticky), which puts it on screen but anywhere in the text order.
const whereScript = (needle) => `(() => {
  const text = (document.body ? document.body.innerText : '').replace(/\\s+/g, ' ').trim().toLowerCase();
  const t = document.querySelector('[data-crawl-target]:not([data-crawl-done])');
  let pinned = false;
  for (let el = t; el && el !== document.body; el = el.parentElement) {
    const p = getComputedStyle(el).position;
    if (p === 'fixed' || p === 'sticky') pinned = true;
  }
  const r = t ? t.getBoundingClientRect() : null;
  return JSON.stringify({ at: text.indexOf(${JSON.stringify(needle)}), length: text.length, scrollY: Math.round(scrollY), height: innerHeight,
    top: r ? Math.round(r.top) : null, bottom: r ? Math.round(r.bottom) : null, pinned });
})()`;

async function check(task, n) {
  const win = openActuationWindow(`reveal-${Date.now()}-${n}`);
  const out = { id: task.id, kind: task.crawl.kind, crawlAfter: task.crawl.inDigestAfter };
  try {
    await withTimeout(win.loadURL(task.url).catch(() => {}), 30000, 'load');
    await sleep(3000);
    const wc = win.webContents;
    const { found } = JSON.parse(await withTimeout(wc.mainFrame.executeJavaScript(FIND_SCRIPT, false), 20000, 'find'));
    const cand = found.find((c) => c.kind === task.crawl.kind && c.label === task.crawl.label);
    if (!cand) {
      out.error = 'control not found';
      return out;
    }
    // The loop digests every turn, so the page has been read once before the click.
    await withTimeout(buildDigest(wc, 60000, task.goal), 60000, 'digest');
    // As executeAction does before every action.
    await markShownBeforeAction(wc);
    const opened = JSON.parse(await withTimeout(wc.mainFrame.executeJavaScript(openScript(cand.id), false), 15000, 'open'));
    if (opened.gone || opened.text.length < 20) {
      out.error = 'did not open';
      return out;
    }
    const needle = norm(Array.isArray(task.expected) ? task.expected[0] : task.expected);
    const digest = await withTimeout(buildDigest(wc, 60000, task.goal), 60000, 'digest');
    out.inExcerpt = norm(digest.excerpt).includes(needle);
    out.inDigest = norm(JSON.stringify(digest)).includes(needle);
    out.where = JSON.parse(await wc.mainFrame.executeJavaScript(whereScript(needle), false));
    out.excerptHead = digest.excerpt.slice(0, 160);
    if (!out.inDigest) out.excerpt = digest.excerpt;
  } catch (err) {
    out.error = String(err && err.message ? err.message : err).slice(0, 200);
  } finally {
    win.destroy();
  }
  return out;
}

// Not top-level await: Electron holds 'ready' until an ESM main module finishes evaluating.
async function main() {
  await app.whenReady();
  app.on('window-all-closed', () => {});
  const all = JSON.parse(readFileSync(tasksFile, 'utf8'));
  const ids = arg('--ids')?.split(',');
  const tasks = all.filter((t) => (!process.argv.includes('--missed') || t.crawl.inDigestAfter === false) && (!ids || ids.includes(t.id)));
  writeFileSync(outFile, '');
  let shown = 0;
  let checked = 0;
  for (const [n, task] of tasks.entries()) {
    const r = await check(task, n);
    appendFileSync(outFile, JSON.stringify(r) + '\n');
    if (!r.error) checked += 1;
    if (r.inDigest) shown += 1;
    console.log(`${r.error ? 'ERR ' : r.inDigest ? 'SEEN' : 'MISS'} ${task.id}${r.error ? ' ' + r.error : ''}`);
  }
  console.log(`${shown}/${checked} opened texts in the next digest (${tasks.length - checked} could not be checked)`);
  // Nothing checked proves nothing.
  app.exit(checked ? 0 : 1);
}
main();
