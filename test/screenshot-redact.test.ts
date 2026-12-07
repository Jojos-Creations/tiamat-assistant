/**
 * Unit coverage for the parts of addons/assistant/main/electron/screenshot-redact.ts that don't
 * need a real BrowserWindow — see that file's header for why the
 * Electron-only orchestration (captureAnnotatedScreenshot itself) is instead
 * proven live by the prototype run recorded in
 * plans/records/act-screenshot-privacy-heuristics.md, the same way
 * actuate.ts's settle-wait is proven live rather than by a fake-window unit
 * test. This file never
 * imports 'electron' — matches test/act-service.test.ts's own convention, so
 * `npm test`'s plain tsx runner (not the real Electron binary) can run it.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeCropRect, selectRefLabels, toCropLocal } from '../main/electron/redact-geometry.js';
import {
  cleanForMatch,
  DIGITS_PATTERN,
  EMAIL_PATTERN,
  LONGTEXT_MIN_WORDS,
  normalizeForMatch,
  stripInvisible,
} from '../main/electron/redact-patterns.js';
import {
  isAllBlack,
  samplePixel,
  samplePointsForRect,
  verifyRedactionPoints,
  type SampleableImage,
} from '../main/electron/redact-pixels.js';

/**
 * Builds exactly the regex a browser would from the SAME exported pattern
 * strings buildScanScript interpolates into the in-page scan (see that
 * file's header) -- this is not a parallel/duplicated reimplementation, it
 * exercises the literal constants production uses.
 */
function findPiiSpans(text: string): { kind: 'email' | 'digits' | 'longtext' }[] {
  const spans: { kind: 'email' | 'digits' | 'longtext' }[] = [];
  const emailRe = new RegExp(EMAIL_PATTERN, 'g');
  const digitsRe = new RegExp(DIGITS_PATTERN, 'g');
  if (emailRe.test(text)) spans.push({ kind: 'email' });
  if (digitsRe.test(text)) spans.push({ kind: 'digits' });
  const wordCount = text.trim().length ? text.trim().split(/\s+/).length : 0;
  if (wordCount > LONGTEXT_MIN_WORDS) spans.push({ kind: 'longtext' });
  return spans;
}

// ---------------------------------------------------------------------------
// computeCropRect: must contain every real probe rect recorded from the
// live prototype run — not a synthetic assumption, the actual sign-in/login
// control positions found on 3 real pages, copied from the prototype's
// results.json (removed from the tree; it is in git history).
// ---------------------------------------------------------------------------

const PROTOTYPE_PROBES = [
  { case: 'fixture-personal-forum', viewport: { width: 1280, height: 868 }, scale: { x: 2, y: 2 }, rect: { x: 2072.484375, y: 28, width: 149.625, height: 68 } },
  { case: 'wikipedia-web-browser', viewport: { width: 1280, height: 868 }, scale: { x: 2, y: 2 }, rect: { x: 2151.8125, y: 50, width: 189.890625, height: 32 } },
  { case: 'hacker-news-front-page', viewport: { width: 1280, height: 868 }, scale: { x: 2, y: 2 }, rect: { x: 2250.34375, y: 23, width: 64.296875, height: 33 } },
] as const;

function rectContains(outer: { x: number; y: number; width: number; height: number }, inner: typeof outer): boolean {
  return (
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height
  );
}

test('the default crop rect contains all three real probe positions from the prototype run', () => {
  for (const r of PROTOTYPE_PROBES) {
    const probeCssRect = {
      x: r.rect.x / r.scale.x,
      y: r.rect.y / r.scale.y,
      width: r.rect.width / r.scale.x,
      height: r.rect.height / r.scale.y,
    };
    const crop = computeCropRect(r.viewport);
    assert.ok(
      rectContains(crop, probeCssRect),
      `${r.case}: crop rect ${JSON.stringify(crop)} does not contain real probe rect ${JSON.stringify(probeCssRect)}`,
    );
  }
});

test('computeCropRect scales with viewport, not a fixed pixel size', () => {
  const small = computeCropRect({ width: 800, height: 600 });
  const large = computeCropRect({ width: 1600, height: 1200 });
  assert.equal(large.width, small.width * 2);
  assert.equal(large.height, small.height * 2);
});

// ---------------------------------------------------------------------------
// toCropLocal
// ---------------------------------------------------------------------------

test('toCropLocal translates a page-space rect into the crop image origin, clipped to its bounds', () => {
  const crop = { x: 900, y: 0, width: 300, height: 100 };
  const inside = toCropLocal({ x: 1000, y: 20, width: 50, height: 10 }, crop);
  assert.deepEqual(inside, { x: 100, y: 20, width: 50, height: 10 });

  // Straddles the crop's left edge -- must clip, not go negative or overhang.
  const straddling = toCropLocal({ x: 880, y: 0, width: 40, height: 10 }, crop);
  assert.equal(straddling.x, 0);
  assert.equal(straddling.width, 20); // only the part from x=900..920 is inside the crop

  // Outside the crop on the X axis (even though its Y range does overlap) --
  // width clips to 0, which is what callers actually filter on
  // (`r.width > 0 && r.height > 0`, see captureAnnotatedScreenshot) to drop a
  // rect with no real area; each axis clips independently, so height alone
  // is not meaningful here.
  const outside = toCropLocal({ x: 0, y: 0, width: 10, height: 10 }, crop);
  assert.equal(outside.width, 0);
});

// ---------------------------------------------------------------------------
// findPiiSpans -- the exact pattern source the in-page scan script
// interpolates (see screenshot-redact.ts's buildScanScript), tested directly.
// ---------------------------------------------------------------------------

test('findPiiSpans matches an email address', () => {
  const spans = findPiiSpans('contact me at jane.doe@example.com for details');
  assert.ok(spans.some((s) => s.kind === 'email'));
});

test('findPiiSpans matches a 7+-digit run shaped like a phone/SSN/card number', () => {
  const spans = findPiiSpans('call 555-867-5309 anytime');
  assert.ok(spans.some((s) => s.kind === 'digits'));
});

test('findPiiSpans does NOT flag a short number like a year or a count', () => {
  const spans = findPiiSpans('posted in 2019, 3 replies');
  assert.ok(!spans.some((s) => s.kind === 'digits'), 'short digit runs must not be treated as PII');
});

test('findPiiSpans flags long free-text prose but not a short UI label', () => {
  const longProse =
    'This is a long personal message with more than fifteen words in it describing something private and specific to one person';
  assert.ok(findPiiSpans(longProse).some((s) => s.kind === 'longtext'));
  assert.ok(!findPiiSpans('Sign in').some((s) => s.kind === 'longtext'));
  assert.ok(!findPiiSpans('Create account').some((s) => s.kind === 'longtext'));
});

// ---------------------------------------------------------------------------
// verifyRedactionPoints / samplePointsForRect -- multi-point sampling with a
// fake image, no Electron NativeImage needed (SampleableImage is structural).
// ---------------------------------------------------------------------------

/** A tiny fake BGRA "image": every pixel is `fill` except any pixel explicitly listed in `leaks`. */
function fakeImage(width: number, height: number, fill: [number, number, number, number], leaks: Map<string, [number, number, number, number]> = new Map()): SampleableImage {
  const bitmap = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const [r, g, b, a] = leaks.get(`${x},${y}`) ?? fill;
      bitmap[i] = b;
      bitmap[i + 1] = g;
      bitmap[i + 2] = r;
      bitmap[i + 3] = a;
    }
  }
  return { getSize: () => ({ width, height }), toBitmap: () => bitmap };
}

test('samplePointsForRect returns 5 distinct points (4 corners + center), all inside the rect', () => {
  const rect = { x: 10, y: 10, width: 20, height: 20 };
  const points = samplePointsForRect(rect);
  assert.equal(points.length, 5);
  for (const p of points) {
    assert.ok(p.x >= rect.x && p.x <= rect.x + rect.width, `${p.name} x out of bounds`);
    assert.ok(p.y >= rect.y && p.y <= rect.y + rect.height, `${p.name} y out of bounds`);
  }
  const names = new Set(points.map((p) => p.name));
  assert.equal(names.size, 5, 'all 5 points should be distinct');
});

test('verifyRedactionPoints reports fully clean when every sample point in every PII rect is black', () => {
  const blackImage = fakeImage(50, 50, [0, 0, 0, 255]);
  const rects = [
    { x: 5, y: 5, width: 20, height: 10 },
    { x: 30, y: 30, width: 15, height: 15 },
  ];
  const result = verifyRedactionPoints(blackImage, rects);
  assert.equal(result.pointsChecked, 10); // 2 rects * 5 points
  assert.equal(result.pointsNonBlack, 0);
  assert.equal(result.allBlack, true);
});

test('verifyRedactionPoints catches a corner leak a center-only check would miss', () => {
  // The rect is black everywhere except its inset top-left sample point
  // (7,7 -- see samplePointsForRect's insetX/insetY for this rect), which a
  // center-only sample (the original prototype's only check) would never see.
  const rect = { x: 5, y: 5, width: 20, height: 20 };
  const leaks = new Map<string, [number, number, number, number]>([['7,7', [255, 255, 255, 255]]]);
  const leaking = fakeImage(50, 50, [0, 0, 0, 255], leaks);

  // Sanity check: a center-only sample (the prototype's original approach)
  // genuinely sees this rect as fully redacted -- the leak is only at a corner.
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  const [cr, cg, cb] = samplePixel(leaking, cx, cy);
  assert.deepEqual([cr, cg, cb], [0, 0, 0], 'sanity: the center pixel alone looks clean');

  const result = verifyRedactionPoints(leaking, [rect]);
  assert.equal(result.allBlack, false, 'multi-point sampling must catch the corner leak the center missed');
  assert.equal(result.pointsNonBlack, 1);
});

// ---------------------------------------------------------------------------
// selectRefLabels
// ---------------------------------------------------------------------------

test('selectRefLabels only labels refs that are both in the digest and inside the crop rect, in encounter order', () => {
  const crop = { x: 900, y: 0, width: 300, height: 100 };
  const digestRefs = ['e1', 'e2', 'e3'];
  const liveRects = [
    { ref: 'e1', rect: { x: 950, y: 10, width: 50, height: 20 } }, // in digest, in crop
    { ref: 'e2', rect: { x: 0, y: 0, width: 50, height: 20 } }, // in digest, OUT of crop
    { ref: 'e9', rect: { x: 960, y: 40, width: 50, height: 20 } }, // in crop, NOT in digest (stale/foreign ref)
    { ref: 'e3', rect: { x: 1000, y: 60, width: 50, height: 20 } }, // in digest, in crop
  ];

  const labels = selectRefLabels(digestRefs, liveRects, crop);

  assert.deepEqual(
    labels.map((l) => l.ref),
    ['e1', 'e3'],
    'e2 is out of crop, e9 is not a real digest ref -- neither should be labeled',
  );
  assert.deepEqual(labels.map((l) => l.label), [1, 2], 'labels are assigned in encounter order starting at 1');
});

test('selectRefLabels returns nothing when no live rect falls inside the crop', () => {
  const crop = { x: 900, y: 0, width: 300, height: 100 };
  const labels = selectRefLabels(['e1'], [{ ref: 'e1', rect: { x: 0, y: 0, width: 10, height: 10 } }], crop);
  assert.deepEqual(labels, []);
});

test('cleanForMatch walks by code point and maps each kept character back to where it sat in the original', () => {
  const tag = String.fromCodePoint(0xe0020);
  const musical = String.fromCodePoint(0x1d173);
  const text = `a${tag}b${musical}⁦c＠d`;
  const { clean, from, to } = cleanForMatch(text, false);
  assert.equal(clean, 'abc@d');
  assert.deepEqual(from, [0, 3, 7, 8, 9], 'start of each kept character in the original (astral characters count two units)');
  assert.deepEqual(to, [1, 4, 8, 9, 10]);
  assert.equal(text.slice(from[0]!, to[4]!), text.slice(0, 10), 'the whole string spans first to last');
  assert.equal(text.slice(from[1]!, to[2]!), `b${musical}⁦c`, 'a match b..c includes the invisible characters between');
  const folded = cleanForMatch('ﬁx', false);
  assert.equal(folded.clean, 'fix');
  assert.deepEqual(folded.from, [0, 0, 1], 'one original character that normalizes to two keeps both mapped to it');
  assert.equal(normalizeForMatch('a\nb c'), 'a b c');
  assert.equal(normalizeForMatch('a\nb c', true), 'abc', 'with line breaks dropped');
  assert.equal(normalizeForMatch('x\u{1F600}y'), 'x\u{1F600}y', 'an astral character that draws something is kept whole');
  assert.equal(normalizeForMatch('a\tb'), 'a b', 'a tab is a blank gap, read as a space');
  assert.equal(stripInvisible(`a${tag}⁦b️c\u0008d\ne`), 'abcd\ne');
});

test('blank gaps between phone digit groups are read as spaces, so the number is still caught', () => {
  const gaps: [string, string][] = [
    ['tab', '\t'], ['vertical tab', '\v'], ['form feed', '\f'], ['Ogham space mark U+1680', '\u1680'], ['braille blank U+2800', '\u2800'],
    ['NBSP', '\u00a0'], ['em space', '\u2003'], ['ideographic space', '\u3000'], ['two tabs', '\t\t'], ['tab then braille blank', '\t\u2800'],
  ];
  for (const [name, gap] of gaps) {
    const text = `Call 555${gap}123${gap}4567 today`;
    assert.equal(normalizeForMatch(text), 'Call 555 123 4567 today', name);
    assert.ok(findPiiSpans(normalizeForMatch(text)).some((s) => s.kind === 'digits'), `${name}: the number is redacted`);
  }
});

test('a run of blank gaps is one space and its match range still covers the whole run in the page text', () => {
  const text = '555\t\t\u2800123';
  const { clean, from, to } = cleanForMatch(text, false);
  assert.equal(clean, '555 123');
  assert.equal(text.slice(from[3]!, to[3]!), '\t\t\u2800', 'the one space maps back to the whole run');
  assert.equal(text.slice(from[0]!, to[6]!), text);
});

test('isAllBlack refuses a capture with nothing painted and accepts one with any content', () => {
  const image = (width: number, height: number, paint: (set: (x: number, y: number, v: number) => void) => void) => {
    const bitmap = Buffer.alloc(width * height * 4, 0);
    paint((x, y, v) => {
      const i = (y * width + x) * 4;
      bitmap[i] = v; bitmap[i + 1] = v; bitmap[i + 2] = v; bitmap[i + 3] = 255;
    });
    return { getSize: () => ({ width, height }), toBitmap: () => bitmap };
  };
  assert.equal(isAllBlack(image(300, 200, () => {})), true, 'never painted');
  assert.equal(isAllBlack(image(300, 200, (set) => { for (let y = 0; y < 200; y++) for (let x = 0; x < 300; x++) set(x, y, 1); })), true, 'near-black');
  assert.equal(isAllBlack(image(300, 200, (set) => { for (let y = 0; y < 200; y++) for (let x = 0; x < 300; x++) set(x, y, 15); })), false, 'a dark page (YouTube rgb 15) is a picture');
  assert.equal(isAllBlack(image(300, 200, (set) => set(0, 0, 255))), false, 'one painted sample point is content');
  assert.equal(isAllBlack({ getSize: () => ({ width: 0, height: 0 }), toBitmap: () => Buffer.alloc(0) }), false, 'an empty image is the empty-capture path, not this one');
});
