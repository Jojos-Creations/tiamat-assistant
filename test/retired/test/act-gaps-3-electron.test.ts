/**
 * The page-side halves of this round, run against the REAL production code in a real (hidden) Electron window:
 * names for pictures the page gave no alt text, refs a hostile frame cannot claim, the look action's capture and
 * redaction, its refusal of a human check, and the stuck-run screenshot on a page that never finishes loading.
 * Same shape as test/act-iframe-digest.test.ts: build electron/ with tsc, serve fixtures, spawn the probe.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer, type Server } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import electronPath from 'electron';

const execFileAsync = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.join(here, 'fixtures', 'act-gaps-3');
const repoRoot = path.join(here, '..');
const buildDir = path.join(repoRoot, `.build-act-gaps-3-${process.pid}`);

function serve(host: string, transform?: (file: string, body: Buffer) => Buffer): Promise<{ server: Server; port: number }> {
  const server = createServer((req, res) => {
    const file = (req.url ?? '/').split('?')[0]!;
    if (file === '/never') return;
    try {
      let body = readFileSync(path.join(fixturesDir, file));
      if (transform) body = transform(file, body);
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end('not found');
    }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, () => {
      const addr = server.address();
      resolve({ server, port: typeof addr === 'object' && addr ? addr.port : 0 });
    });
  });
}

let mainServer: Server;
let crossServer: Server;
let out: string;
const line = <T>(key: string): T => {
  const m = out.match(new RegExp(`^${key}:(.*)$`, 'm'));
  assert.ok(m, `no ${key} line in probe output:\n${out}`);
  return JSON.parse(m![1]!) as T;
};

before(async () => {
  // Its own output folder (the other act tests build into dist-electron at the same time), deleted first so a stale
  // build can never stand in for this one; inside the repo so the build still finds node_modules.
  execFileSync('rm', ['-rf', buildDir]);
  execFileSync('npx', ['tsc', '-p', 'tsconfig.electron.json', '--outDir', buildDir], { cwd: repoRoot, stdio: 'pipe' });
  assert.ok(existsSync(path.join(buildDir, 'addons', 'assistant', 'main', 'electron', 'look.js')), 'the build produced addons/assistant/main/electron/look.js');
  let crossPort = 0;
  const [m, c] = await Promise.all([
    serve('127.0.0.1', (file, body) => (file === '/frames.html' || file === '/look-crosssite.html' ? Buffer.from(body.toString('utf8').replaceAll('__CROSS_PORT__', String(crossPort))) : body)),
    serve('localhost'),
  ]);
  mainServer = m.server;
  crossServer = c.server;
  crossPort = c.port;
  const { stdout } = await execFileAsync(electronPath as unknown as string, [path.join(fixturesDir, 'probe.mjs'), `http://127.0.0.1:${m.port}`, buildDir], {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: 120_000,
  });
  out = stdout;
});

after(() => {
  execFileSync('rm', ['-rf', buildDir]);
  mainServer?.closeAllConnections();
  crossServer?.closeAllConnections();
  mainServer?.close();
  crossServer?.close();
});

type Listed = { name: string; role: string; unlabelled: boolean }[];

test('pictures with no alt text are named from their lazy-load file, srcset, description, enclosing wrapper or card, and marked unlabelled', () => {
  const listed = line<Listed>('IMAGES');
  const byName = (re: RegExp) => listed.find((e) => re.test(e.name));
  assert.ok(byName(/Sunset over Lisbon harbour/), `data-src file words, got ${JSON.stringify(listed)}`);
  assert.ok(byName(/Old stone bridge dawn/), `srcset file words, got ${JSON.stringify(listed)}`);
  assert.ok(byName(/^Chart of winter rainfall$/), `aria-describedby, got ${JSON.stringify(listed)}`);
  assert.ok(byName(/^Hotel Aurora, Lisbon$/), `the card's heading, got ${JSON.stringify(listed)}`);
  assert.ok(byName(/Open the photo album/), `the clickable wrapper's words, got ${JSON.stringify(listed)}`);
  for (const re of [/Sunset over Lisbon/, /Old stone bridge/, /Hotel Aurora/, /photo album/]) {
    assert.equal(byName(re)!.unlabelled, true, `a name taken from around the picture is marked unlabelled: ${re}`);
  }
});

test('a link that is only a picture takes the heading of its card as its name', () => {
  const links = line<string[]>('LINKS');
  assert.ok(links.includes('Riverside Cafe, Porto'), `got ${JSON.stringify(links)}`);
});

test('a picture with its own alt text is not marked, and a picture with nothing real to say is still left out', () => {
  const listed = line<Listed>('IMAGES');
  const alt = listed.find((e) => e.name === 'Aerial photo of the harbour');
  assert.ok(alt, JSON.stringify(listed));
  assert.equal(alt!.unlabelled, false);
  const images = listed.filter((e) => e.role === 'image');
  // lazy, srcset, described, card, holder, alt: the blank one and the two sharing a long section are not listed.
  assert.equal(images.length, 6, `got ${JSON.stringify(images)}`);
  assert.ok(!images.some((e) => /Some words that belong to the whole section/.test(e.name)), 'a block shared by two pictures names neither');
});

test('a big canvas with no words is listed as unlabelled, one with an aria-label is not', () => {
  const listed = line<Listed>('IMAGES');
  const charts = listed.filter((e) => e.role === 'chart');
  assert.equal(charts.find((c) => c.name === 'Monthly sales')?.unlabelled, false);
  assert.equal(charts.find((c) => /^unlabelled canvas/.test(c.name))?.unlabelled, true, JSON.stringify(charts));
});

test('a cross-origin frame cannot claim refs outside its own range', () => {
  const els = line<{ ref: string; name: string; frame: string | null }[]>('FRAMES');
  assert.ok(els.some((e) => e.name === 'Top page button' && e.frame === null), JSON.stringify(els));
  assert.ok(els.some((e) => e.name === 'Benign frame button' && e.frame !== null), `positive control: a benign frame is still read, got ${JSON.stringify(els)}`);
  const hostile = els.filter((e) => /^Hostile frame/.test(e.name));
  assert.deepEqual(hostile, [], `a frame that seeds the counter or writes data-sb-ref gets none of its elements listed, got ${JSON.stringify(hostile)}`);
  for (const e of els.filter((x) => x.frame)) assert.ok(Number(e.ref.slice(1)) >= 100_000, JSON.stringify(e));
});

type Looked = { ok: boolean; error?: string; size?: { width: number; height: number }; name?: string; pii?: number[]; body?: number[]; centre?: number[] };
const black = (p: number[] | undefined) => !!p && p.every((c) => c < 20);

test('look on a canvas below the fold of a hidden window captures that box, with personal text over it blacked out', () => {
  const digest = line<{ chart: { unlabelled: boolean }; photo: { unlabelled: boolean } }>('LOOKDIGEST');
  assert.equal(digest.chart.unlabelled, true);
  const r = line<Looked>('LOOKCHART');
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(r.size!.width >= 300 && r.size!.width <= 700 && r.size!.height >= 200, `just the element's box, got ${JSON.stringify(r.size)}`);
  assert.ok(black(r.pii), `the email over the picture is blacked out, got ${JSON.stringify(r.pii)}`);
  assert.ok(r.body![0]! > 200 && r.body![1]! < 50, `the chart itself is not blacked out, got ${JSON.stringify(r.body)}`);
});

test('look on an <img> shows the picture itself while other pictures stay blacked out', () => {
  const r = line<Looked>('LOOKIMG');
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(r.centre![2]! > 200 && r.centre![0]! < 50, `the image the model asked for is shown, got ${JSON.stringify(r.centre)}`);
  assert.ok(black(r.other), `a second picture over the same box is blacked out (it is red), got ${JSON.stringify(r.other)}`);
});

test('a link that is just one picture is marked picture, and a look through it shows that picture with others blacked out', () => {
  const r = line<{ links: { name: string; picture: boolean }[]; looked: Looked & { other?: number[] } }>('LOOKLINK');
  assert.deepEqual(r.links.filter((l) => l.picture).map((l) => l.name), ['Photo of a sign'], `only the thumbnail link, not the text link or the icon, got ${JSON.stringify(r.links)}`);
  assert.equal(r.looked.ok, true, JSON.stringify(r.looked));
  assert.ok(r.looked.centre![2]! > 200 && r.looked.centre![0]! < 50, `the picture inside the link is shown, got ${JSON.stringify(r.looked.centre)}`);
  assert.ok(black(r.looked.other), `a second picture over its box is blacked out, got ${JSON.stringify(r.looked.other)}`);
});

test('a page copying the requested ref onto another picture does not get that picture shown', () => {
  const r = line<Looked & { decoy?: number[]; otherListed: boolean }>('LOOKCOPY');
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(r.centre![2]! > 200 && r.centre![0]! < 50, `positive control: the picture asked for is still shown, got ${JSON.stringify(r.centre)}`);
  assert.ok(black(r.decoy), `the picture that took the ref is still blacked out, got ${JSON.stringify(r.decoy)}`);
});

for (const [key, where] of [['LOOKSHADOW', 'an open shadow root'], ['LOOKFRAME', 'a same-origin frame with border and padding']] as const) {
  test(`look on a picture inside ${where} blacks out an email and a second picture over its box`, () => {
    const r = line<Looked & { other?: number[]; leftEdge?: number[]; rightEdge?: number[] }>(key);
    assert.equal(r.ok, true, `the scan reaches into it, so the look succeeds, got ${JSON.stringify(r)}`);
    assert.ok(black(r.pii), `the email is blacked out, got ${JSON.stringify(r.pii)}`);
    assert.ok(black(r.other), `the second picture is blacked out, got ${JSON.stringify(r.other)}`);
    assert.ok(r.centre![2]! > 200 && r.centre![0]! < 50, `the picture asked for is shown, got ${JSON.stringify(r.centre)}`);
    // The box is mapped to the page exactly (past the frame's border and padding): both edges of the capture are still the picture.
    for (const edge of [r.leftEdge, r.rightEdge]) assert.ok(edge![2]! > 200 && edge![0]! < 50, `the capture is exactly the picture's box, got ${JSON.stringify([r.leftEdge, r.rightEdge])}`);
  });
}

for (const [key, what] of [['LOOKCLOSED', 'a closed shadow root'], ['LOOKSANDBOX', 'a frame it cannot read']] as const) {
  test(`look is refused when ${what} lies over the picture, since what it shows cannot be checked`, () => {
    const r = line<Looked>(key);
    assert.equal(r.ok, false, `nothing is sent, got ${JSON.stringify(r)}`);
    assert.match(r.error ?? '', /safely blacked out/, JSON.stringify(r));
    assert.ok(r.size === undefined && r.centre === undefined, 'no pixels came back');
  });
}

// Text a page script cannot place. The main process reads the page through the debugger, so these succeed with the email black.
for (const [key, where] of [
  ['LOOKCDP_DIV', 'a closed shadow root on a plain div'],
  ['LOOKCDP_SLOTTED', 'a custom element with a light-DOM child and a closed root'],
  ['LOOKCDP_INOPEN', 'a closed root inside an open shadow root'],
  ['LOOKCDP_INFRAME', 'a closed root inside a same-origin frame'],
  ['LOOKCDP_SELECT', 'a collapsed select whose chosen option is an email'],
] as const) {
  test(`look with an email in ${where}: the email is blacked out and the picture asked for is shown`, () => {
    const r = line<Looked & { pii2?: number[] }>(key);
    assert.equal(r.ok, true, `positive control: the look still works, got ${JSON.stringify(r)}`);
    assert.ok(black(r.pii) && black(r.pii2), `no readable email pixel, got ${JSON.stringify([r.pii, r.pii2])}`);
    assert.ok(r.centre![2]! > 200 && r.centre![0]! < 50, `the picture itself is shown, got ${JSON.stringify(r.centre)}`);
  });
}

// PII that markup splits across text nodes (no single node is an email or 8 digits). Grouped by block-level ancestor and
// blacked out as a whole; the closed-root pages are readable only by the debugger pass, so they test it alone.
for (const [key, where, parts] of [
  ['LOOKSPLIT_EMAIL', 'an email split by <b> (joe | @example.com)', ['first', 'second']],
  ['LOOKSPLIT_PHONE', 'a phone number split by a <span> (555 | 123 | 4567)', ['first', 'second', 'third']],
  ['LOOKSPLIT_CLOSED_EMAIL', 'an email split by <b> inside a closed shadow root', ['first', 'second']],
  ['LOOKSPLIT_CLOSED_PHONE', 'a phone number split by a <span> inside a closed shadow root', ['first', 'second', 'third']],
] as const) {
  test(`look with ${where}: every part is blacked out and the picture asked for is shown`, () => {
    const r = line<Looked & Record<string, number[]>>(key);
    assert.equal(r.ok, true, `positive control: the look still works, got ${JSON.stringify(r)}`);
    for (const part of parts) assert.ok(black(r[part]), `the ${part} part is readable, got ${JSON.stringify(r[part])}`);
    assert.ok(r.centre![2]! > 200 && r.centre![0]! < 50, `the picture itself is shown, got ${JSON.stringify(r.centre)}`);
  });
}

for (const key of ['LOOKSPLIT_EMAIL_PAGESCAN', 'LOOKSPLIT_PHONE_PAGESCAN']) {
  test(`the page scan on its own groups text nodes by block (${key})`, () => {
    const r = line<{ groupMatches: number; rects: number }>(key);
    assert.ok(r.groupMatches >= 2, `every text node of the split string is matched, got ${JSON.stringify(r)}`);
    assert.ok(r.rects >= 2, JSON.stringify(r));
  });
}

// Text that single-node patterns miss. The "closed" pages can only be read by the debugger pass, so they test it alone.
for (const [key, where, parts] of [
  ['LOOKLINE_FLEX_EMAIL', 'an email split over two flex items (joe | @example.com)', ['first', 'second']],
  ['LOOKLINE_FLEX_CLOSED_EMAIL', 'an email split over two flex items inside a closed shadow root', ['first', 'second']],
  ['LOOKLINE_GRID_PHONE', 'a phone number split over three grid cells', ['first', 'second', 'third']],
  ['LOOKLINE_FLOAT_EMAIL', 'an email split over two floats', ['first', 'second']],
  ['LOOKLINE_TABLE_EMAIL', 'an email split over two table cells', ['first', 'second']],
  ['LOOKPSEUDO_EMAIL', 'an email that is only ::before / ::after content', ['beforeStart', 'beforeEnd', 'afterStart', 'afterEnd']],
  ['LOOKPSEUDO_CLOSED_EMAIL', 'an email that is only ::before content inside a closed shadow root', ['first', 'second']],
  ['LOOKZW_EMAIL', 'an email with a zero-width space before the @', ['first', 'second']],
  ['LOOKZW_CLOSED_EMAIL', 'an email with a zero-width space before the @ inside a closed shadow root', ['first', 'second']],
  ['LOOKZW_CLOSED_PHONE', 'a phone number with zero-width spaces inside a closed shadow root', ['first', 'second']],
  ['LOOKBIDI_EMAIL', 'an email with a bidi isolate (U+2066) before the @', ['first', 'second']],
  ['LOOKBIDI_CLOSED_EMAIL', 'an email with a bidi isolate (U+2066) before the @ inside a closed shadow root', ['first', 'second']],
  ['LOOKNEWLINE_EMAIL', 'an email split by a newline inside one text node (two lines)', ['first', 'second']],
  ['LOOKVS_PHONE', 'a phone number with variation selectors (U+FE0F) between the groups', ['first', 'second']],
  ['LOOKPHONE_SHAPES', '(555) 123-4567 and 555.123.4567', ['paren1', 'paren2', 'dot1', 'dot2']],
  ['LOOKPHONE_SHAPES_CLOSED', '(555) 123-4567 and 555.123.4567 inside a closed shadow root', ['paren1', 'paren2', 'dot1', 'dot2']],
] as const) {
  test(`look with ${where}: every part is blacked out and the picture asked for is shown`, () => {
    const r = line<Looked & Record<string, number[]>>(key);
    assert.equal(r.ok, true, `positive control: the look still works, got ${JSON.stringify(r)}`);
    for (const part of parts) assert.ok(black(r[part]), `the ${part} part is readable, got ${JSON.stringify(r[part])}`);
    assert.ok(r.centre![2]! > 200 && r.centre![0]! < 50, `the picture itself is shown, got ${JSON.stringify(r.centre)}`);
    if (key.startsWith('LOOKPHONE_SHAPES')) {
      for (const part of ['price1', 'price2']) assert.ok(!black(r[part]) && r[part]![0]! > 200, `a price and a year are left readable (yellow), got ${JSON.stringify(r[part])}`);
    }
  });
}

test('the page scan on its own sees through a zero-width space and reads the parenthesised and dotted phone shapes', () => {
  const zw = line<{ email: number; digits: number }>('LOOKZW_EMAIL_PAGESCAN');
  assert.ok(zw.email >= 1, `the email with the zero-width space is matched, got ${JSON.stringify(zw)}`);
  const bidi = line<{ email: number; digits: number }>('LOOKBIDI_EMAIL_PAGESCAN');
  assert.ok(bidi.email >= 1, `the email with the bidi isolate is matched by the page scan, got ${JSON.stringify(bidi)}`);
  const nl = line<{ email: number; digits: number }>('LOOKNEWLINE_EMAIL_PAGESCAN');
  assert.ok(nl.email >= 1, `the email split by a newline is matched by the page scan, got ${JSON.stringify(nl)}`);
  const vs = line<{ email: number; digits: number }>('LOOKVS_PHONE_PAGESCAN');
  assert.ok(vs.digits >= 1, `the phone number with variation selectors is matched by the page scan, got ${JSON.stringify(vs)}`);
  const shapes = line<{ email: number; digits: number }>('LOOKPHONE_SHAPES_PAGESCAN');
  assert.equal(shapes.digits, 2, `(555) 123-4567 and 555.123.4567, not the price or the year, got ${JSON.stringify(shapes)}`);
});

test('look blacks out a second picture and a typed value inside a closed shadow root, and still shows the picture asked for', () => {
  const r = line<Looked & { other?: number[]; input?: number[] }>('LOOKCDPFORM');
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(black(r.other), `the picture in the closed root (it is red) is blacked out, got ${JSON.stringify(r.other)}`);
  assert.ok(black(r.input), `the input in the closed root is blacked out, got ${JSON.stringify(r.input)}`);
  assert.ok(r.centre![2]! > 200 && r.centre![0]! < 50, `the picture asked for is shown, got ${JSON.stringify(r.centre)}`);
});

test('the debugger is released after a look, and a session someone else already holds is shared and left attached', () => {
  assert.deepEqual(line('CDPDETACH'), { attachedAfter: false });
  const r = line<Looked & { attachedAfter: boolean }>('CDPSHARED');
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(black(r.pii), `redaction still ran on the shared session, got ${JSON.stringify(r.pii)}`);
  assert.equal(r.attachedAfter, true, 'a session this look did not start is not detached');
});

for (const [key, what] of [['CDPATTACHFAIL', 'the debugger cannot be attached (developer tools or another client holds it)'], ['CDPSNAPFAIL', 'the snapshot of the page fails']] as const) {
  test(`look sends nothing when ${what}`, () => {
    const r = line<Looked>(key);
    assert.equal(r.ok, false, JSON.stringify(r));
    assert.match(r.error ?? '', /safely blacked out/, JSON.stringify(r));
    assert.ok(r.size === undefined && r.centre === undefined && r.pii === undefined, 'no pixels came back');
  });
}

test('the shared capture sends nothing when the main-process read fails or reports something over the crop it cannot read', () => {
  assert.deepEqual(line('CDPEXTRA'), { controlOk: true, failed: true, unread: true });
});

test('a frame from another site over the crop is unscannable to the main-process read, and one away from it is not', () => {
  const r = line<{ attached: boolean; overlapping: string[] | null; away: string[] | null }>('CDPFRAME');
  assert.equal(r.attached, true);
  assert.ok(r.overlapping && r.overlapping.some((u) => /embedded iframe/.test(u)), JSON.stringify(r));
  assert.deepEqual(r.away, [], JSON.stringify(r));
});

test("look refuses a ref in another site's frame, a non-picture and an unknown ref", () => {
  const e = line<{ frameRef: string; button: string; unknown: string }>('LOOKERR');
  assert.match(e.frameRef, /embedded frame/);
  assert.match(e.button, /image, a chart or a link marked picture/);
  assert.match(e.unknown, /not in the current digest/);
});

test('look is never taken of a page showing a human check', () => {
  const r = line<Looked>('LOOKWALL');
  assert.equal(r.ok, false);
  assert.match(r.error ?? '', /human check/);
});

test('the stuck-run screenshot comes back on a page that never stops loading, instead of hanging', () => {
  const r = line<{ loading: boolean; returned: boolean }>('HANGSHOT');
  assert.equal(r.loading, true, 'positive control: the page really is still loading');
  assert.equal(r.returned, true, JSON.stringify(r));
});
