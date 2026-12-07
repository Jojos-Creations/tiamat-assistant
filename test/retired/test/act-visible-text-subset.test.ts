/**
 * The excerpt may only remove text from what `innerText` reads, never add to it or reorder it. Random pages mix every
 * way of hiding text, every way the browser leaves text undrawn, and ordinary layout; each word on a page is a token,
 * and the tokens in the real compiled digest's excerpt must be a subsequence of the tokens in `document.body.innerText`.
 * Words carry letters whose case folds change length or depend on context (İ, ẞ, final sigma split across elements,
 * ligatures), and on pages with nothing hidden every word innerText reads must be in the excerpt whole.
 * Set VISIBLE_TEXT_SEED to replay a run.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { buildElectron, removeBuild, runProbe } from './support/electron-probe.js';

const PAGES = 400;
const PLAIN = 120;
const SEED = Number(process.env.VISIBLE_TEXT_SEED ?? Date.now() % 1_000_000);

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(here, '..');

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One random page's HTML. */
// Letters whose lower case is longer, needs its neighbours, or is shared with another letter, and other scripts.
const MARKS = ['', '', '', 'İ', 'ı', 'ẞ', 'ß', 'Σ', 'ς', 'ﬁ', 'Ǆ', 'Ω', 'Я', 'É', '中', 'ا'];

function randomPage(seed: number, plain = false): string {
  const r = rng(seed);
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)] as T;
  let n = 0;
  const used: number[] = [];
  // A token is a word; now and then one repeats, so order, not just presence, is tested.
  const word = (): string => {
    const k = used.length && r() < 0.15 ? pick(used) : n++;
    used.push(k);
    const core = pick(['tok', 'Tok', 'TOK']);
    return `${pick(MARKS)}${core}${k}x${pick(MARKS)}`;
  };
  const words = (): string => Array.from({ length: 1 + Math.floor(r() * 4) }, word).join(pick([' ', '  ', '\n', '  ']));
  const line = (): string => Array.from({ length: 1 + Math.floor(r() * 3) }, word).join(' ');
  const scripts: string[] = [];
  let ids = 0;
  // Wrappers: each takes the inner HTML and returns it wrapped. Hidden, undrawn and ordinary ones alike.
  const wraps: ((inner: string) => string)[] = [
    (i) => `<p>${i}</p>`,
    (i) => `<div>${i}</div>`,
    (i) => `<span>${i}</span>`,
    (i) => `<p style="opacity:0">${i}</p>`,
    (i) => `<p style="opacity:0.05">${i}</p>`,
    (i) => `<div style="opacity:0.5">${i}</div>`,
    (i) => `<p style="filter:opacity(0)">${i}</p>`,
    (i) => `<p style="position:absolute;left:-9999px">${i}</p>`,
    (i) => `<p style="position:absolute;top:-9999px">${i}</p>`,
    (i) => `<p style="clip-path:inset(50%)">${i}</p>`,
    (i) => `<p style="clip-path:polygon(0 0,0 0,0 0)">${i}</p>`,
    (i) => `<p style="clip-path:circle(0)">${i}</p>`,
    (i) => `<div style="width:1px;height:1px;overflow:hidden">${i}</div>`,
    (i) => `<div style="overflow:hidden;width:200px"><p style="margin-left:5000px;white-space:nowrap">${i}</p></div>`,
    (i) => `<div style="contain:paint;width:200px"><p style="text-indent:5000px;white-space:nowrap">${i}</p></div>`,
    (i) => `<p style="transform:scale(0)">${i}</p>`,
    (i) => `<p style="color:transparent">${i}</p>`,
    (i) => `<p style="color:#fff">${i}</p>`,
    (i) => `<p style="font-size:1px">${i}</p>`,
    (i) => `<p style="visibility:hidden">${i}</p>`,
    (i) => `<div style="visibility:hidden"><span style="visibility:visible">${i}</span></div>`,
    (i) => `<div style="display:none">${i}</div>`,
    (i) => `<div style="display:contents">${i}</div>`,
    (i) => `<div style="display:contents;opacity:0">${i}</div>`,
    (i) => `<div style="display:contents;visibility:hidden">${i}</div>`,
    (i) => `<details>${i}<summary>${words()}</summary>${words()}</details>`,
    (i) => `<details open><summary>${words()}</summary>${i}</details>`,
    (i) => `<div style="content-visibility:hidden">${i}</div>`,
    (i) => `<div style="content-visibility:hidden"><span style="display:contents">${i}</span></div>`,
    (i) => `<div hidden="until-found">${i}</div>`,
    (i) => `<section style="content-visibility:auto;contain-intrinsic-size:auto 300px">${i}</section>`,
    (i) => `<canvas>${i}</canvas>`,
    (i) => `<canvas><span style="display:contents">${i}</span></canvas>`,
    (i) => `<video>${i}</video>`,
    (i) => `<audio>${i}</audio>`,
    (i) => `<meter value="1">${i}</meter>`,
    (i) => `<progress>${i}</progress>`,
    (i) => `<table><tr><td>${i}</td><td style="opacity:0">${words()}</td><td>${words()}</td></tr></table>`,
    (i) => `<pre>${i}</pre>`,
    (i) => `<p style="text-transform:uppercase">${i}</p>`,
    (i) => `<p style="text-transform:capitalize">${i}</p>`,
    (i) => `<p style="white-space:pre-line">${i}</p>`,
    (i) => `<ruby>${i}<rt>${words()}</rt></ruby>`,
    (i) => `<math><mi>x</mi><mo>=</mo><mtext>${i}</mtext></math>`,
    (i) => `<svg width="300" height="30"><text x="0" y="20">${i}</text></svg>`,
    (i) => `<select><option>${i}</option><option>${words()}</option></select>`,
    (i) => `<textarea>${i}</textarea>`,
    (i) => `<noscript>${i}</noscript>`,
    (i) => `<template>${i}</template>`,
    (i) => `<dialog open>${i}</dialog>`,
    (i) => `<div style="position:sticky;top:0">${i}</div>`,
    (i) => `<div style="position:fixed;right:0;bottom:0">${i}</div>`,
    (i) => `${i}<br>${words()}`,
    (i) => {
      const id = `p${ids++}`;
      scripts.push(`document.getElementById('${id}').showPopover();`);
      return `<div style="overflow:hidden;width:0;height:0"><div id="${id}" popover="manual">${i}</div></div>`;
    },
    (i) => {
      const id = `s${ids++}`;
      scripts.push(`document.getElementById('${id}').attachShadow({ mode: 'open' }).innerHTML = '<p>${line()}</p><div><slot></slot></div><p style="opacity:0">${line()}</p>';`);
      return `<div id="${id}">${i}</div>`;
    },
    (i) => {
      const id = `c${ids++}`;
      scripts.push(`document.getElementById('${id}').attachShadow({ mode: 'closed' }).innerHTML = '<b>${line()}</b>';`);
      return `<div id="${id}">${i}</div>`;
    },
    (i) => {
      const id = `f${ids++}`;
      scripts.push(`document.getElementById('${id}').attachShadow({ mode: 'open' }).innerHTML = '<slot>${line()}</slot>';`);
      return `<div id="${id}">${i}</div>`;
    },
  ];
  // Nothing hidden: what innerText reads here, a person sees.
  const shown: ((inner: string) => string)[] = [
    (i) => `<p>${i}</p>`,
    (i) => `<div>${i}</div>`,
    (i) => `<span>${i}</span>`,
    (i) => `<div style="opacity:0.6">${i}</div>`,
    (i) => `<div style="display:contents">${i}</div>`,
    (i) => `<p style="text-transform:uppercase">${i}</p>`,
    (i) => `<p style="text-transform:lowercase">${i}</p>`,
    (i) => `<p style="text-transform:capitalize">${i}</p>`,
    (i) => `<p lang="tr" style="text-transform:uppercase">${i}</p>`,
    (i) => `<pre>${i}</pre>`,
    (i) => `<table><tr><td>${i}</td><td>${words()}</td></tr></table>`,
    (i) => `${i}<br>${words()}`,
  ];
  // A word split across elements, so each half is cased on its own: final sigma, a ligature, a dotted capital.
  const split = (): string => pick([`${word()}ΟΔΟ<b>Σ</b>`, `${word()}ΟΔΟ<b>Σ</b>Σ`, `<b>İ</b>${word()}`, `${word()}<i>ﬁ</i>`, `${word()}<b>ẞ</b>`]);
  wraps.push((i) => `<p>${i} ${split()}</p>`);
  shown.push((i) => `<p>${i} ${split()}</p>`);
  const node = (depth: number): string => {
    if (depth >= 3 || r() < 0.3) return words();
    const inner = Array.from({ length: 1 + Math.floor(r() * 3) }, () => (r() < 0.5 ? words() : node(depth + 1))).join(' ');
    return pick(plain ? shown : wraps)(inner);
  };
  const body = Array.from({ length: plain ? 6 + Math.floor(r() * 6) : 25 + Math.floor(r() * 20) }, () => node(0)).join('\n');
  return `<!doctype html><html><head><meta charset="utf-8"><title>p${seed}</title></head><body style="background:#fff;color:#111;font:16px sans-serif">${body}<script>${scripts.join('\n')}</script></body></html>`;
}

const tokens = (text: string): string[] => text.match(/tok\d+x/gi) ?? [];
const wordsOf = (text: string): string[] => text.split(/\s+/).filter(Boolean);

/** Whether `sub` is a subsequence of `full`: each of its items found in `full`, after the one before it. */
function subsequence(sub: string[], full: string[]): { ok: boolean; at: number } {
  let j = 0;
  for (let i = 0; i < sub.length; i++) {
    while (j < full.length && full[j] !== sub[i]) j++;
    if (j === full.length) return { ok: false, at: i };
    j++;
  }
  return { ok: true, at: -1 };
}

type Page = { url: string; excerpt: string; innerText: string };
let build: string | undefined;
let server: Server | undefined;
let pages: Page[] = [];
let plainPages: Page[] = [];
let scratch: string | undefined;

before(async () => {
  build = buildElectron(repoRoot, 'visible-subset');
  server = createServer((req, res) => {
    const m = /^\/(page|plain)\/(\d+)$/.exec(req.url ?? '');
    res.writeHead(m ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
    res.end(m ? randomPage(Number(m[2]), m[1] === 'plain') : 'not found');
  });
  const port = await new Promise<number>((resolve) => server!.listen(0, '127.0.0.1', () => resolve((server!.address() as { port: number }).port)));
  const urls = Array.from({ length: PAGES }, (_, k) => `http://127.0.0.1:${port}/page/${SEED * 1000 + k}`);
  urls.push(...Array.from({ length: PLAIN }, (_, k) => `http://127.0.0.1:${port}/plain/${SEED * 1000 + k}`));
  scratch = mkdtempSync(path.join(tmpdir(), 'visible-subset-'));
  const jobFile = path.join(scratch, 'jobs.json');
  const outFile = path.join(scratch, 'pages.json');
  writeFileSync(jobFile, JSON.stringify([{ id: 'pages', mode: 'pages', urls, outFile }]));
  const out = await runProbe(path.join(here, 'fixtures', 'act-visible-text', 'probe.mjs'), [jobFile], { cwd: repoRoot, build, timeoutMs: 600_000 });
  const line = /^JOB:pages:(.*)$/m.exec(out);
  assert.ok(line, out.slice(-2000));
  const done = JSON.parse(line[1] as string) as { pages?: number; error?: string };
  assert.equal(done.pages, PAGES + PLAIN, JSON.stringify(done));
  const all = JSON.parse(readFileSync(outFile, 'utf8')) as Page[];
  pages = all.slice(0, PAGES);
  plainPages = all.slice(PAGES);
});

after(() => {
  removeBuild(build);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  server?.closeAllConnections();
  server?.close();
});

test(`on ${PAGES} random pages (seed ${SEED}), every word in the excerpt is in innerText, in innerText's order`, () => {
  assert.equal(pages.length, PAGES);
  const bad: string[] = [];
  for (const page of pages) {
    const got = tokens(page.excerpt);
    const check = subsequence(got, tokens(page.innerText));
    if (!check.ok) bad.push(`${page.url}: "${got[check.at]}" (word ${check.at} of the excerpt) is not next in innerText`);
  }
  assert.deepEqual(bad, [], `replay with VISIBLE_TEXT_SEED=${SEED}`);
});

test('controls: the pages hide words innerText reads, and the excerpt keeps most of the rest', (t) => {
  let read = 0;
  let kept = 0;
  let removed = 0;
  for (const page of pages) {
    const inner = tokens(page.innerText);
    const got = new Set(tokens(page.excerpt));
    read += inner.length;
    kept += got.size;
    removed += inner.filter((t) => !got.has(t)).length;
  }
  t.diagnostic(`innerText read ${read} words; the excerpt kept ${kept} distinct, and left out ${removed}`);
  assert.ok(read > PAGES * 20, `innerText read ${read} words`);
  assert.ok(removed > PAGES * 3, `the filter removed only ${removed} of ${read} words: the pages hide too little to test it`);
  assert.ok(kept > read / 4, `the excerpt kept only ${kept} of ${read} words`);
});

test(`on ${PLAIN} random pages with nothing hidden (seed ${SEED}), every word innerText reads is in the excerpt`, () => {
  assert.equal(plainPages.length, PLAIN);
  const bad: string[] = [];
  let read = 0;
  for (const page of plainPages) {
    const got = new Set(wordsOf(page.excerpt));
    const inner = wordsOf(page.innerText);
    read += inner.length;
    const lost = inner.filter((w) => !got.has(w));
    if (lost.length) bad.push(`${page.url}: ${JSON.stringify(lost.slice(0, 5))} of ${inner.length}`);
  }
  assert.ok(read > PLAIN * 10, `positive control: innerText read ${read} words`);
  assert.deepEqual(bad, [], `replay with VISIBLE_TEXT_SEED=${SEED}`);
});
