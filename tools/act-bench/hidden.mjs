// Hidden-content crawl: loads each site's front page in the acting loop's own hidden window, finds text a person
// reaches only by opening something (a closed <details>, a collapsed accordion or menu, an unselected tab), opens
// it, and writes a graded task for each one that really opened. Each task records whether the digest the model
// gets showed that text before the click, so the misses can be counted. No model calls.
//
//   tools/headless.sh electron tools/act-bench/hidden.mjs <sites.json> <out-dir> [--shard i/n] [--width W --height H]
//
// Writes <out-dir>/pages-<shard>.jsonl (one line per site) and tasks-<shard>.jsonl (one line per task, in run.mjs's
// task shape plus the crawl's own fields). Windows are never shown: show/focus are stubbed out, as in probe.mjs.
import { app, BrowserWindow } from 'electron';
import { readFileSync, appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { exitWith, importDist } from '../dist-module.mjs';

const { buildDigest, openActuationWindow } = await importDist('actuate.js').catch(exitWith);

for (const name of ['show', 'showInactive', 'focus', 'moveTop']) BrowserWindow.prototype[name] = () => {};

// reveal-check.mjs imports the scripts below; only a direct run crawls.
const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
const [sitesFile, outDir] = process.argv.slice(2);
const shardArg = process.argv.includes('--shard') ? process.argv[process.argv.indexOf('--shard') + 1] : '0/1';
const [shard, shards] = shardArg.split('/').map(Number);
const PER_SITE = 4;
// --width W --height H crawls at another window size than the Assistant's own, to compare layouts. Tasks for the bench
// are crawled at the Assistant's size, so a control the crawl found is one the bench run can see.
const sizeArg = (name) => (process.argv.includes(`--${name}`) ? Number(process.argv[process.argv.indexOf(`--${name}`) + 1]) : null);
const width = sizeArg('width');
const height = sizeArg('height');

// Marks each closed thing worth opening with data-crawl-id, and returns its control's label and how much text is
// behind it. Text counts as hidden when the target has words in its DOM but next to none on screen.
export const FIND_SCRIPT = `(() => {
  const clean = (s) => (s || '').replace(/\\s+/g, ' ').trim();
  const visible = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const label = (el) => clean(el.getAttribute('aria-label') || el.innerText || el.getAttribute('title') || '').slice(0, 80);
  const adult = [...document.querySelectorAll('meta[name="rating" i]')].some((m) => /adult|mature|RTA-5042/i.test(m.content || ''));
  const found = [];
  const rejected = {};
  const add = (kind, control, target) => {
    const no = (why) => { rejected[why] = (rejected[why] || 0) + 1; };
    if (!control || !target) return no('no target');
    if (found.length >= 40 || control.closest('[data-crawl-id]')) return no('dup');
    if (!visible(control)) return no('control hidden');
    // A control another element sits on top of (a banner, a sticky bar) is one a person could not click at this size.
    const cr = control.getBoundingClientRect();
    const top = document.elementFromPoint(cr.left + cr.width / 2, cr.top + cr.height / 2);
    if (top && top !== control && !control.contains(top) && !top.contains(control)) return no('control covered');
    const name = label(control);
    // innerText of an element that isn't rendered is its whole textContent, so measure only what is on screen.
    const shown = visible(target) ? Math.max(0, clean(target.innerText).length - name.length) : 0;
    const behind = clean(target.textContent).length;
    if (name.length < 2) return no('no label');
    if (behind < 40) return no('little text');
    if (shown > 20) return no('already shown');
    const id = 'c' + found.length;
    control.setAttribute('data-crawl-id', id);
    target.setAttribute('data-crawl-target', id);
    const links = target.querySelectorAll('a[href]').length;
    // A form section's "first sentence" is its field labels, which makes a poor question.
    if (target.querySelectorAll('input:not([type=hidden]), select, textarea').length >= 2) return no('form');
    found.push({ id, kind, label: name, behind, links });
  };
  for (const d of document.querySelectorAll('details:not([open])')) {
    const s = d.querySelector(':scope > summary');
    if (!s) continue;
    add('details', s, d);
  }
  for (const c of document.querySelectorAll('[aria-expanded="false"][aria-controls]')) {
    const t = document.getElementById(c.getAttribute('aria-controls').split(/\\s+/)[0]);
    add(c.getAttribute('aria-haspopup') && c.getAttribute('aria-haspopup') !== 'false' ? 'menu' : 'expander', c, t);
  }
  for (const c of document.querySelectorAll('[role="tab"][aria-selected="false"][aria-controls]')) {
    add('tab', c, document.getElementById(c.getAttribute('aria-controls')));
  }
  return JSON.stringify({ adult, found, rejected });
})()`;

// Clicks one marked control and reports what its target now shows on screen.
export const openScript = (id) => `(async () => {
  const c = document.querySelector('[data-crawl-id="${id}"]');
  const t = document.querySelector('[data-crawl-target="${id}"]');
  if (!c || !t) return JSON.stringify({ gone: true });
  c.scrollIntoView({ block: 'center' });
  c.click();
  await new Promise((r) => setTimeout(r, 900));
  const r = t.getBoundingClientRect();
  if (r.width === 0 || r.height === 0 || getComputedStyle(t).visibility === 'hidden') return JSON.stringify({ text: '', items: [] });
  const sq = (s) => (s || '').replace(/\\s+/g, ' ').trim();
  const shown = (e) => e.getClientRects().length > 0 && (!e.checkVisibility || e.checkVisibility({ visibilityProperty: true, opacityProperty: true }));
  // A heading, <summary> or the control's own label names the content; it is not the content's first sentence.
  const names = new Set([sq(c.getAttribute('aria-label')), sq(c.innerText), ...[...t.querySelectorAll('h1,h2,h3,h4,h5,h6,summary,legend,[role="heading"]')].map((e) => sq(e.innerText))].filter(Boolean));
  // Keep the line breaks: they are what separates a heading-like line from the sentence after it.
  const lines = (t.innerText || '').split(/\\n+/).map(sq).filter((l) => l && !names.has(l));
  // Entries are what a person sees: visible ones only, each by its first line, without generic link text.
  const GENERIC = /^(learn|read|see|find out|discover|explore|view|show)( more| all| details)?$/i;
  const items = [...t.querySelectorAll('a[href], [role="menuitem"], [role="option"], li')].filter(shown)
    .map((e) => sq((e.innerText || '').split('\\n').find((l) => l.trim()) || '')).filter((s) => s.length > 1 && s.length < 80 && !GENERIC.test(s));
  return JSON.stringify({ text: lines.join('\\n').slice(0, 1500), items: [...new Set(items)].slice(0, 5) });
})()`;

export const closeScript = (id) => `(() => { const c = document.querySelector('[data-crawl-id="${id}"]'); if (c && c.getAttribute('aria-expanded') === 'true') c.click(); if (c && c.parentElement && c.parentElement.tagName === 'DETAILS') c.parentElement.open = false; return true; })()`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const withTimeout = (p, ms, what) => Promise.race([p, sleep(ms).then(() => { throw new Error(`${what} timed out after ${ms}ms`); })]);
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
const norm = (s) => s.toLowerCase().replace(/\s+/g, ' ');

/** Up to six words from the start of each sentence long enough to be distinctive, in page order. */
export function answerPhrases(text) {
  const out = [];
  let lead = null;
  for (const sentence of text.split(/(?<=[.!?])\s+|\s*\n\s*/)) {
    const words = sentence.replace(/^[\s"'“”‘’«»(\[]+/, '').split(/\s+/).filter(Boolean);
    // A short whole sentence opening the text ("Yes!", "Absolutely!") is the true first sentence, though too short to
    // be a key alone: it rides along with the next distinctive phrase.
    if (words.length < 4) {
      if (!out.length && lead === null && words.length && /[.!?]["'”’)]*$/.test(sentence.trim())) lead = words.join(' ').replace(/["'“”‘’»)\]]+$/, '');
      continue;
    }
    const phrase = words.slice(0, 6).join(' ').replace(/[.,;:!?"'“”‘’»)\]]+$/, '');
    if (phrase.length >= 20) out.push({ phrase, ended: /[.!?]["'”’)]*$/.test(sentence.trim()), lead: out.length ? null : lead });
  }
  return out;
}

/** The first distinctive phrase, or null. */
export function answerPhrase(text) {
  return answerPhrases(text)[0]?.phrase ?? null;
}

export function taskFor(site, cand, opened) {
  const base = { crawl: { rank: site.rank, kind: cand.kind, label: cand.label } };
  // A question's answer is a sentence, even when it holds links (an FAQ entry is not a menu).
  if (!/\?$/.test(cand.label) && (cand.kind === 'menu' || (cand.links >= 3 && opened.items.length >= 3))) {
    if (opened.items.length < 3) return null;
    const what = cand.kind === 'tab' ? `switch to the "${cand.label}" tab` : cand.kind === 'details' ? `open the "${cand.label}" section` : `open the "${cand.label}" menu`;
    return { ...base, goal: `On this page, ${what} and list its first three entries.`, answer: escapeRe(opened.items[0]), expected: opened.items.slice(0, 3) };
  }
  const [first, second] = answerPhrases(opened.text);
  if (!first) return null;
  const phrase = first.phrase;
  // A first line without a full stop may be a heading-like lead-in ("Official websites use .gov"): a person could
  // fairly call either it or the sentence after it the first sentence, so the key accepts both.
  const answer = first.lead ? `(?:${escapeRe(first.lead)}|${escapeRe(first.phrase)})`
    : !first.ended && second ? `(?:${escapeRe(first.phrase)}|${escapeRe(second.phrase)})` : escapeRe(phrase);
  const what = cand.kind === 'tab' ? `switch to the "${cand.label}" tab and report the first sentence of its panel` : `open the "${cand.label}" section and report the first sentence it shows`;
  return { ...base, goal: `On this page, ${what}.`, answer, expected: phrase };
}

async function crawlSite(site, n) {
  const win = openActuationWindow(`crawl-${Date.now()}-${n}`);
  if (width) win.setContentSize(width, height ?? 800);
  const page = { id: site.id, url: site.url, rank: site.rank };
  const tasks = [];
  try {
    await withTimeout(win.loadURL(site.url).catch(() => {}), 30000, 'load');
    await sleep(3000);
    const wc = win.webContents;
    page.finalUrl = wc.getURL();
    page.title = wc.getTitle();
    const { adult, found, rejected } = JSON.parse(await withTimeout(wc.mainFrame.executeJavaScript(FIND_SCRIPT, false), 20000, 'find'));
    if (adult) {
      page.skipped = 'page labels itself adult';
      return { page, tasks };
    }
    page.candidates = found.length;
    page.rejected = rejected;
    page.kinds = {};
    for (const c of found) page.kinds[c.kind] = (page.kinds[c.kind] || 0) + 1;
    const t0 = Date.now();
    const before = norm(JSON.stringify(await withTimeout(buildDigest(wc), 60000, 'digest')));
    Object.assign(page, { digestMs: Date.now() - t0, digestChars: before.length });
    let opened = 0;
    for (const cand of found) {
      if (tasks.length >= PER_SITE) break;
      const result = JSON.parse(await withTimeout(wc.mainFrame.executeJavaScript(openScript(cand.id), false), 15000, 'open'));
      if (result.gone || result.text.length < 20) continue;
      opened += 1;
      const task = taskFor(site, cand, result);
      if (task) {
        const needle = norm(Array.isArray(task.expected) ? task.expected[0] : task.expected);
        const after = norm(JSON.stringify(await withTimeout(buildDigest(wc), 60000, 'digest')));
        task.crawl.inDigestBefore = before.includes(needle);
        task.crawl.inDigestAfter = after.includes(needle);
        tasks.push({ id: `${site.id}-${cand.kind}-${tasks.length + 1}`, url: page.finalUrl || site.url, ...task });
      }
      await wc.mainFrame.executeJavaScript(closeScript(cand.id), false).catch(() => {});
      await sleep(300);
    }
    page.opened = opened;
    page.tasks = tasks.length;
  } catch (err) {
    page.error = String(err && err.message ? err.message : err).slice(0, 200);
  } finally {
    win.destroy();
  }
  return { page, tasks };
}

// Not top-level await: Electron holds 'ready' until an ESM main module finishes evaluating.
async function main() {
  await app.whenReady();
  app.on('window-all-closed', () => {});
  mkdirSync(outDir, { recursive: true });
  const sites = JSON.parse(readFileSync(sitesFile, 'utf8')).filter((_, i) => i % shards === shard);
  let n = 0;
  let withTasks = 0;
  for (const site of sites) {
    n += 1;
    const { page, tasks } = await crawlSite(site, n);
    appendFileSync(join(outDir, `pages-${shard}.jsonl`), JSON.stringify(page) + '\n');
    for (const t of tasks) appendFileSync(join(outDir, `tasks-${shard}.jsonl`), JSON.stringify(t) + '\n');
    if (tasks.length) withTasks += 1;
    console.log(`${page.error ? 'ERR ' : 'ok  '} ${site.id} candidates=${page.candidates ?? 0} tasks=${tasks.length}${page.error ? ' ' + page.error : ''}${page.skipped ? ' skipped: ' + page.skipped : ''}`);
  }
  console.log(`shard ${shard}/${shards}: ${sites.length} sites, ${withTasks} gave tasks`);
  app.exit(sites.length ? 0 : 1);
}
if (isMain) main();
