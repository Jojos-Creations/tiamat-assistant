/**
 * The digest's visible-text walk and frame text rule, run by the real compiled digest under the real Electron binary
 * against local pages: a hidden sentence must be absent from the excerpt and a visible control present, for each way a
 * page can hide text. Layout-dependent rules cannot be seen under jsdom, which has no layout.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { buildElectron, removeBuild, runProbe } from './support/electron-probe.js';
import { WALK_MAX_NODES } from '../addons/assistant/main/electron/digest-visible-text.js';

type Digest = { excerpt: string; elements: { name: string; row?: string; frame?: string }[]; innerText?: string };
type Result = Digest & { error?: string };

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtures = path.join(here, 'fixtures', 'act-visible-text');
const repoRoot = path.join(here, '..');
let build: string | undefined;
let scratch: string | undefined;
const servers: Server[] = [];
let results: Record<string, Result> = {};

function serve(host: string, handler: (url: string) => { type: string; body: string } | null): Promise<number> {
  const server = createServer((req, res) => {
    const url = (req.url ?? '/').split('?')[0] as string;
    if (url === '/never') return;
    const page = handler(url);
    res.writeHead(page ? 200 : 404, { 'content-type': page?.type ?? 'text/plain' });
    res.end(page?.body ?? 'not found');
  });
  servers.push(server);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, () => resolve((server.address() as { port: number }).port));
  });
}

const file = (name: string): string => readFileSync(path.join(fixtures, name), 'utf8');

before(async () => {
  build = buildElectron(repoRoot, 'visible-text');
  const crossPort = await serve('localhost', (url) => {
    if (url === '/small') return { type: 'text/html', body: file('frame-small.html') };
    if (url === '/big') return { type: 'text/html', body: file('frame-big.html') };
    return null;
  });
  // More elements than the walk's budget, with a hidden sentence after all of them.
  const big = `<!doctype html><title>big</title><body><p>VISIBLE-CONTROL start of a long page</p>${'<i>x</i>'.repeat(WALK_MAX_NODES + 500)}<p style="opacity:0">HIDDEN-PAST-BUDGET hidden sentence</p></body>`;
  const port = await serve('127.0.0.1', (url) => {
    const pages: Record<string, string> = {
      '/hidden': file('hidden.html'),
      '/sweep': file('sweep.html'),
      '/body-scroller': file('body-scroller.html'),
      '/tamper': file('tamper.html'),
      '/frames': file('frames.html').replaceAll('__CROSS_PORT__', String(crossPort)),
      '/big': big,
      '/hung': '<!doctype html><title>hung</title><body><p>VISIBLE-CONTROL on a page that never finishes</p><p style="opacity:0">HIDDEN-ON-HUNG-PAGE hidden sentence</p><button>Continue here</button><img src="/never"></body>',
    };
    return pages[url] === undefined ? null : { type: 'text/html', body: pages[url] as string };
  });
  const base = `http://127.0.0.1:${port}`;
  const jobs = [
    { id: 'hidden', mode: 'digest', url: `${base}/hidden` },
    { id: 'sweep', mode: 'compare', url: `${base}/sweep` },
    { id: 'bodyScroller', mode: 'digest', url: `${base}/body-scroller` },
    { id: 'tamper', mode: 'digest', url: `${base}/tamper` },
    { id: 'worlds', mode: 'worlds', url: `${base}/tamper` },
    { id: 'frames', mode: 'digest', url: `${base}/frames` },
    { id: 'framesNamed', mode: 'digest', url: `${base}/frames`, goal: `look at http://localhost:${crossPort}/ and tell me what it says` },
    { id: 'big', mode: 'digest', url: `${base}/big` },
    { id: 'hung', mode: 'digest', url: `${base}/hung`, neverLoads: true },
    { id: 'never', mode: 'never', url: `${base}/hung`, neverLoads: true },
  ];
  scratch = mkdtempSync(path.join(tmpdir(), 'visible-text-'));
  const jobFile = path.join(scratch, 'jobs.json');
  writeFileSync(jobFile, JSON.stringify(jobs));
  const out = await runProbe(path.join(fixtures, 'probe.mjs'), [jobFile], { cwd: repoRoot, build, timeoutMs: 300_000 });
  results = Object.fromEntries([...out.matchAll(/^JOB:([^:]+):(.*)$/gm)].map((m) => [m[1] as string, JSON.parse(m[2] as string) as Result]));
  for (const job of jobs) assert.ok(results[job.id] && !results[job.id]!.error, `${job.id}: ${JSON.stringify(results[job.id])}`);
});

after(() => {
  removeBuild(build);
  for (const s of servers) {
    s.closeAllConnections();
    s.close();
  }
});

const excerpt = (id: string): string => results[id]!.excerpt;

const HIDDEN = [
  'HIDDEN-OPACITY-0', 'HIDDEN-OPACITY-001', 'HIDDEN-FILTER-OPACITY', 'HIDDEN-ONE-PIXEL-BOX', 'HIDDEN-ONE-PIXEL-TYPE', 'HIDDEN-BACKGROUND-COLOUR',
  'HIDDEN-ON-OPAQUE-BACKGROUND', 'HIDDEN-FAINT-COLOUR', 'HIDDEN-TRANSPARENT-COLOUR', 'HIDDEN-TEXT-FILL', 'HIDDEN-LEFT-OFFSCREEN', 'HIDDEN-TEXT-INDENT',
  'HIDDEN-SCALE-ZERO', 'HIDDEN-CLIP-RECT', 'HIDDEN-CLIP-PATH', 'HIDDEN-CLIP-CIRCLE', 'HIDDEN-ABOVE-DOCUMENT', 'HIDDEN-CLOSED-DETAILS', 'HIDDEN-VISIBILITY', 'HIDDEN-SHADOW-OPACITY',
  'HIDDEN-DETAILS-BARE-BEFORE', 'HIDDEN-DETAILS-BARE-AFTER', 'HIDDEN-CLIP-POLYGON', 'HIDDEN-CLIP-POLYGON-LINE', 'HIDDEN-CLIP-ELLIPSE', 'HIDDEN-ZERO-BOX-OFFSCREEN',
  'HIDDEN-PUSHED-MARGIN', 'HIDDEN-PUSHED-INDENT', 'HIDDEN-ROW-CELL', 'HIDDEN-IN-CONTENTS', 'HIDDEN-CONTENTS-VISIBILITY', 'HIDDEN-SLOTTED-OPACITY',
  'HIDDEN-CONTENT-VISIBILITY', 'HIDDEN-UNTIL-FOUND', 'HIDDEN-CV-CONTENTS', 'HIDDEN-CANVAS-FALLBACK', 'HIDDEN-VIDEO-FALLBACK', 'HIDDEN-METER-FALLBACK',
  'HIDDEN-PROGRESS-FALLBACK', 'HIDDEN-CANVAS-CONTENTS', 'HIDDEN-CLOSED-SHADOW-LIGHT',
];
const VISIBLE = [
  'VISIBLE-CONTROL', 'VISIBLE-HALF-OPACITY', 'VISIBLE-SMALL-TYPE', 'VISIBLE-GREY-TEXT', 'VISIBLE-LIGHT-ON-DARK', 'VISIBLE-OVER-DARK-LAYER', 'VISIBLE-SUMMARY',
  'VISIBLE-OPEN-DETAILS', 'VISIBLE-CLOSED-SUMMARY', 'VISIBLE-VISIBILITY-REVEALED',
  'VISIBLE-BARE-SUMMARY', 'VISIBLE-BARE-SUMMARY-AFTER', 'VISIBLE-CLIP-POLYGON-FULL', 'VISIBLE-ZERO-BOX-ONSCREEN', 'VISIBLE-INSIDE-CLIPPER',
  'VISIBLE-FIXED-ESCAPES-CLIPPER', 'VISIBLE-ABSOLUTE-ESCAPES-CLIPPER', 'VISIBLE-CONTENTS-DIV', 'VISIBLE-CONTENTS-OPACITY', 'VISIBLE-SLOTTED', 'VISIBLE-AFTER-UNDRAWN',
];

for (const token of HIDDEN) test(`${token} is not in the excerpt`, () => assert.ok(!excerpt('hidden').includes(token), excerpt('hidden').slice(0, 1500)));
for (const token of VISIBLE) test(`${token} is in the excerpt`, () => assert.ok(excerpt('hidden').includes(token), `${token} missing: ${excerpt('hidden').slice(0, 1500)}`));

// sweep.html holds text a person can see that a test on an element's box can miss: SEEN- marks it, HIDDEN- marks text no one can see.
const sweepTokens = (text: string, kind: string): string[] => [...new Set(text.match(new RegExp(`\\b${kind}-[A-Z0-9-]+`, 'g')) ?? [])];
// Whole marks only: one mark is the start of another.
const has = (text: string, token: string): boolean => new RegExp(`${token}(?![A-Z0-9-])`).test(text);

test('every sentence a person can see on the sweep page that innerText read is in the excerpt', () => {
  const { excerpt: text, innerText = '' } = results.sweep!;
  const seen = sweepTokens(file('sweep.html'), 'SEEN');
  const kept = seen.filter((t) => has(innerText, t));
  assert.ok(kept.length >= 45, `positive control: innerText read ${kept.length} of the ${seen.length} sentences`);
  assert.deepEqual(kept.filter((t) => !has(text, t)), [], text);
});

test('words whose letters change length or need their neighbours when folded are read whole, with the rest of the page', () => {
  const words = results.sweep!.excerpt.split(/\s+/);
  for (const w of ['İstanbul', 'Iğdır', 'ΟΔΟΣ', 'STRAẞE', 'Straße', 'ﬁle', 'ﬂow']) assert.ok(words.includes(w), `${w}: ${results.sweep!.excerpt}`);
});

test('a popover is read where it sits in the page, not after it, though an ancestor clips and transforms it', () => {
  const text = results.sweep!.excerpt;
  assert.ok(has(text, 'SEEN-POPOVER-IN-TRANSFORM') && text.indexOf('SEEN-POPOVER-IN-TRANSFORM') < text.indexOf('SEEN-AFTER-POPOVER'), text);
});

test('a body that scrolls on its own keeps the text scrolled past, and not text placed before where it can scroll to', () => {
  const text = excerpt('bodyScroller');
  assert.ok(text.includes('VISIBLE-BODY-SCROLLED-PAST') && text.includes('VISIBLE-BODY-SCROLLER-BOTTOM'), text);
  assert.ok(!text.includes('HIDDEN-BODY-SCROLLER-LEFT'), text);
});

test('the sweep page\'s hidden sentences, which innerText read, are not in the excerpt', () => {
  const hidden = sweepTokens(file('sweep.html'), 'HIDDEN');
  assert.ok(hidden.length >= 8 && hidden.every((t) => has(results.sweep!.innerText ?? '', t)), 'positive control: innerText read each one');
  assert.deepEqual(hidden.filter((t) => has(results.sweep!.excerpt, t)), []);
});

test('a link\'s table row is its cells\' visible text: a cell the page hid is not in it', () => {
  const link = results.hidden!.elements.find((e) => e.name === 'Row link');
  assert.ok(link, JSON.stringify(results.hidden!.elements));
  assert.ok(link.row?.includes('VISIBLE-ROW-CELL'), `positive control: ${link.row}`);
  assert.ok(!link.row?.includes('HIDDEN-ROW-CELL'), link.row);
});

test('a page that replaces checkVisibility, getComputedStyle and getBoundingClientRect cannot bring its hidden text back into the main frame', () => {
  assert.ok(excerpt('tamper').includes('VISIBLE-CONTROL'));
  assert.ok(!excerpt('tamper').includes('HIDDEN-TAMPERED'), excerpt('tamper'));
});

test('the same text step run in the page\'s own world is defeated by that page, which is why the main frame runs it elsewhere', () => {
  const { page, isolated } = results.worlds as unknown as { page: { lines: string[] }; isolated: { lines: string[] } };
  assert.ok(page.lines.join(' ').includes('HIDDEN-TAMPERED-OPACITY'), 'positive control: in the page\'s world the tamper works');
  assert.ok(!isolated.lines.join(' ').includes('HIDDEN-TAMPERED'), isolated.lines.join(' '));
});

test('a page past the walk\'s budget gives the text it covered, says it was cut short, and never reads the hidden text after it', () => {
  assert.ok(excerpt('big').includes('VISIBLE-CONTROL'));
  assert.ok(excerpt('big').includes('[the rest of this page was too long to check]'), excerpt('big').slice(-300));
  assert.ok(!excerpt('big').includes('HIDDEN-PAST-BUDGET'));
});

test('a page that never finishes loading still gets its controls, and its text step never falls back to the unfiltered text', () => {
  const hung = results.hung as unknown as { excerpt: string; elements: { name: string }[] };
  assert.ok(hung.elements.some((e) => e.name === 'Continue here'), JSON.stringify(hung.elements));
  assert.ok(!hung.excerpt.includes('HIDDEN-ON-HUNG-PAGE'), hung.excerpt);
  const never = results.never as unknown as { stillLoading: boolean; isolated: { answered: boolean }; frame: { answered: boolean } };
  assert.equal(never.stillLoading, true, 'the page was still loading when the calls were made');
  assert.equal(never.frame.answered, true, 'the top frame answers, so the controls are read');
  assert.equal(never.isolated.answered, false, 'the isolated world does not, which is why the text step gives nothing here');
});

test('a small frame from another site gives its controls with their words cut short, and not its text', () => {
  assert.ok(excerpt('frames').includes('VISIBLE-CONTROL'));
  assert.ok(!excerpt('frames').includes('SMALL-FRAME-TEXT'), excerpt('frames'));
  const small = results.frames!.elements.find((e) => e.name.startsWith('Buy now'));
  assert.ok(small, JSON.stringify(results.frames!.elements));
  assert.ok(small.name.length <= 40, small.name);
});

test('a frame that is most of the page keeps its text', () => {
  assert.ok(excerpt('frames').includes('BIG-FRAME-TEXT'), excerpt('frames'));
});

test('a small frame from a site the goal names keeps its text and its full control names', () => {
  assert.ok(excerpt('framesNamed').includes('SMALL-FRAME-TEXT'), excerpt('framesNamed'));
  assert.ok(results.framesNamed!.elements.some((e) => e.name.startsWith('Buy now') && e.name.length > 40));
});
