/**
 * The pure parts of addons/assistant/main/electron/cdp-redact.ts (the main process's own read of a page for `look`), and its session handling against
 * a fake debugger. The real thing, against closed shadow roots and a collapsed select in a hidden window, is in
 * test/act-gaps-3-electron.test.ts.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { WebContents } from 'electron';
import { analyzeSnapshot, openCdpSession, quadBox, resolveCandidates, textIsPii, type Candidate, type Snapshot } from '../main/electron/cdp-redact.js';
import { DIGITS_PATTERN, EMAIL_PATTERN } from '../main/electron/redact-patterns.js';

const crop = { x: 0, y: 0, width: 300, height: 200 };

test('textIsPii applies the email, digit-run and long-text rules', () => {
  assert.equal(textIsPii('joe.reed@example.com'), true);
  assert.equal(textIsPii('call 555 123 4567 now'), true);
  assert.equal(textIsPii(Array.from({ length: 16 }, (_, i) => `w${i}`).join(' ')), true);
  assert.equal(textIsPii('Sign in'), false);
  assert.equal(textIsPii('   '), false);
});

/** A snapshot with one document: text (an email), text (harmless), an input, a select, an img with a ref, an iframe with a document, an iframe without one. */
function snapshot(): Snapshot {
  const strings = ['#text', 'joe.reed@example.com', 'Sign in', 'INPUT', 'SELECT', 'IMG', 'data-sb-ref', 'e7', 'IFRAME', 'DIV', ''];
  const nodeName = [9, 0, 0, 3, 4, 5, 8, 8, 9];
  return {
    strings,
    documents: [
      {
        nodes: {
          nodeName,
          nodeValue: [-1, 1, 2, -1, -1, -1, -1, -1, -1],
          backendNodeId: [100, 101, 102, 103, 104, 105, 106, 107, 108],
          attributes: [[], [], [], [], [], [6, 7], [], [], []],
          contentDocumentIndex: { index: [6], value: [1] },
        },
        // Every node but the first div is laid out; the layout text is what is drawn.
        layout: { nodeIndex: [1, 2, 3, 4, 5, 6, 7, 8], text: [1, 2, -1, -1, -1, -1, -1, -1] },
      },
    ],
  };
}

test('analyzeSnapshot lists PII text, form controls and pictures (with their ref), and frame owners with no document', () => {
  const found = analyzeSnapshot(snapshot());
  assert.deepEqual(found, [
    { kind: 'text', backendNodeId: 101 },
    { kind: 'box', backendNodeId: 103, tag: 'INPUT', ref: null },
    { kind: 'box', backendNodeId: 104, tag: 'SELECT', ref: null },
    { kind: 'box', backendNodeId: 105, tag: 'IMG', ref: 'e7' },
    { kind: 'frame', backendNodeId: 107, tag: 'IFRAME' },
  ] satisfies Candidate[]);
});

/**
 * <div>  <b>joe</b>@example.com </div>  <div> 3 <span>x</span> </div>  <div> <i>joe</i> <div>@example.com</div> </div>
 * Nodes: 0 root, 1 div A, 2 b, 3 "joe", 4 "@example.com", 5 div B, 6 "hello", 7 span(inline), 8 "there", 9 div C, 10 i, 11 "joe", 12 div D, 13 "@example.com"
 */
function splitSnapshot(): Snapshot {
  const strings = ['#document', 'DIV', 'B', '#text', 'SPAN', 'I', 'joe', '@example.com', 'hello', 'there', 'block', 'inline'];
  const names = [0, 1, 2, 3, 3, 1, 3, 4, 3, 1, 5, 3, 1, 3];
  const values = [-1, -1, -1, 6, 7, -1, 8, -1, 9, -1, -1, 6, -1, 7];
  const parents = [-1, 0, 1, 2, 1, 0, 5, 5, 7, 0, 9, 10, 9, 12];
  const display: Record<number, number> = { 0: 10, 1: 10, 2: 11, 5: 10, 7: 11, 9: 10, 10: 11, 12: 10 };
  const laid = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13];
  return {
    strings,
    documents: [
      {
        nodes: { nodeName: names, nodeValue: values, backendNodeId: names.map((_, i) => 100 + i), attributes: names.map(() => []), parentIndex: parents },
        layout: { nodeIndex: laid, text: laid.map((n) => (names[n] === 3 ? values[n]! : -1)), styles: laid.map((n) => [display[n] ?? 10]) },
      },
    ],
  };
}

test('analyzeSnapshot joins the text nodes of one block, so an email split by markup is listed in every part', () => {
  const found = analyzeSnapshot(splitSnapshot());
  const text = found.filter((c) => c.kind === 'text').map((c) => c.backendNodeId);
  // 103 "joe" and 104 "@example.com" share block A (through the inline <b>); nothing else is PII on its own.
  assert.ok(text.includes(103) && text.includes(104), `both parts of the split email, got ${JSON.stringify(text)}`);
  // "hello"/"there" are harmless; "joe" (111) and "@example.com" (113) are in different blocks (C and D): not joined.
  assert.deepEqual(text.filter((id) => id !== 103 && id !== 104), [], `nothing else, got ${JSON.stringify(text)}`);
});

test('analyzeSnapshot without parent information treats every text node as its own group (no joining)', () => {
  const snap = splitSnapshot();
  delete snap.documents[0]!.nodes.parentIndex;
  assert.deepEqual(analyzeSnapshot(snap), []);
});

test('analyzeSnapshot reads every document, so text in a frame or a closed root is listed', () => {
  const snap = snapshot();
  snap.documents.push({
    nodes: { nodeName: [0], nodeValue: [1], backendNodeId: [900], attributes: [[]] },
    layout: { nodeIndex: [0], text: [1] },
  });
  assert.ok(analyzeSnapshot(snap).some((c) => c.kind === 'text' && c.backendNodeId === 900));
});

test('quadBox covers a rotated quad with its bounding box and rejects a malformed one', () => {
  assert.deepEqual(quadBox([50, 1187, 349, 1213, 332, 1413, 33, 1387]), { x: 33, y: 1187, width: 316, height: 226 });
  assert.equal(quadBox([1, 2, 3]), null);
  assert.equal(quadBox([0, 0, Number.NaN, 0, 1, 1, 0, 1]), null);
});

test('resolveCandidates blacks out boxes in the crop, spares only the exact asked-for picture, and reports unreadable frames', () => {
  const cands: Candidate[] = [
    { kind: 'text', backendNodeId: 1 },
    { kind: 'box', backendNodeId: 2, tag: 'IMG', ref: 'e1' },
    { kind: 'box', backendNodeId: 3, tag: 'IMG', ref: 'e1' },
    { kind: 'box', backendNodeId: 4, tag: 'SELECT', ref: null },
    { kind: 'text', backendNodeId: 5 },
    { kind: 'frame', backendNodeId: 6, tag: 'IFRAME' },
  ];
  const at = new Map<number, { x: number; y: number; width: number; height: number }[]>([
    [1, [{ x: 10, y: 10, width: 100, height: 20 }]],
    [2, [{ x: 0, y: 0, width: 300, height: 200 }]],
    [3, [{ x: 20, y: 20, width: 50, height: 50 }]],
    [4, [{ x: 10, y: 150, width: 100, height: 20 }]],
    [5, [{ x: 900, y: 900, width: 100, height: 20 }]],
    [6, [{ x: 500, y: 500, width: 10, height: 10 }]],
  ]);
  const scan = resolveCandidates(cands, (c) => at.get(c.backendNodeId) ?? null, crop, { ref: 'e1', rect: { x: 0, y: 0, width: 300, height: 200 } });
  assert.deepEqual(scan.unscannable, [], 'the frame is outside the crop');
  // spared: node 2 (ref and box match). Not spared: node 3 (same ref, other box), the select, the email. Not listed: node 5 (outside the crop).
  assert.deepEqual(scan.rects.map((r) => r.x), [10, 20, 10]);

  // A picture inside a link carries the asked-for ref as data-sb-look instead: spared on the same terms.
  const viaLink: Candidate[] = [{ kind: 'box', backendNodeId: 2, tag: 'IMG', ref: null, look: 'e1' }, { kind: 'box', backendNodeId: 3, tag: 'IMG', ref: null, look: 'e1' }];
  assert.deepEqual(resolveCandidates(viaLink, (c) => at.get(c.backendNodeId) ?? null, crop, { ref: 'e1', rect: { x: 0, y: 0, width: 300, height: 200 } }).rects.map((r) => r.x), [20]);

  at.set(6, [{ x: 20, y: 20, width: 10, height: 10 }]);
  assert.equal(resolveCandidates(cands, (c) => at.get(c.backendNodeId) ?? null, crop).unscannable.length, 1, 'a frame overlapping the crop is unscannable');
});

test('resolveCandidates treats a node it cannot locate as unscannable', () => {
  const scan = resolveCandidates([{ kind: 'text', backendNodeId: 1 }], () => null, crop);
  assert.equal(scan.unscannable.length, 1);
});

type Fake = { isAttached: () => boolean; attach: (v: string) => void; detach: () => void; sendCommand: (m: string, p?: object) => Promise<unknown> };
const withDebugger = (dbg: Fake): WebContents => ({ debugger: dbg }) as unknown as WebContents;

test('openCdpSession fails closed (null) when the debugger cannot be attached', () => {
  const wc = withDebugger({ isAttached: () => false, attach: () => { throw new Error('Another debugger is already attached'); }, detach: () => {}, sendCommand: async () => ({}) });
  assert.equal(openCdpSession(wc), null);
});

test('openCdpSession attaches, detaches what it attached, and leaves a session it found alone', () => {
  const calls: string[] = [];
  let attached = false;
  const dbg: Fake = { isAttached: () => attached, attach: () => { attached = true; calls.push('attach'); }, detach: () => { attached = false; calls.push('detach'); }, sendCommand: async () => ({}) };
  openCdpSession(withDebugger(dbg))!.close();
  assert.deepEqual(calls, ['attach', 'detach']);
  calls.length = 0;
  attached = true;
  openCdpSession(withDebugger(dbg))!.close();
  assert.deepEqual(calls, [], 'a session someone else holds is neither attached nor detached');
});

test('a session whose snapshot fails, or whose page is too big to place, scans to null', async () => {
  const failing = openCdpSession(withDebugger({ isAttached: () => false, attach: () => {}, detach: () => {}, sendCommand: async () => { throw new Error('boom'); } }))!;
  assert.equal(await failing.scan(crop), null);
  const big = snapshot();
  const doc = big.documents[0]!;
  const n = 4_100;
  doc.nodes = { nodeName: Array(n).fill(3), nodeValue: Array(n).fill(-1), backendNodeId: Array.from({ length: n }, (_, i) => i), attributes: Array(n).fill([]) };
  doc.layout = { nodeIndex: Array.from({ length: n }, (_, i) => i), text: Array(n).fill(-1) };
  const huge = openCdpSession(withDebugger({ isAttached: () => false, attach: () => {}, detach: () => {}, sendCommand: async () => big }))!;
  assert.equal(await huge.scan(crop), null);
});

test('a session scans: snapshot, then the quads of what it listed', async () => {
  const dbg: Fake = {
    isAttached: () => false,
    attach: () => {},
    detach: () => {},
    sendCommand: async (method, params) => {
      if (method === 'DOMSnapshot.captureSnapshot') return snapshot();
      const id = (params as { backendNodeId: number }).backendNodeId;
      return { quads: [[id % 100, 10, id % 100 + 20, 10, id % 100 + 20, 30, id % 100, 30]] };
    },
  };
  const scan = await openCdpSession(withDebugger(dbg))!.scan(crop);
  assert.ok(scan);
  assert.equal(scan!.rects.length, 4, 'the email text, the input, the select and the img (no spare given)');
  assert.deepEqual(scan!.unscannable, ['an embedded iframe that cannot be read']);
});

// ---------------------------------------------------------------------------
// Text on one visual line but in separate blocks, pseudo-element text, invisible characters, phone shapes, quad batches.
// ---------------------------------------------------------------------------

interface Piece { text: string; x: number; y?: number; w?: number; h?: number; pseudo?: boolean }
/** Each piece is a block-level box of its own (a flex item, grid cell or table cell) holding one text node or one `::before`; `x`/`y`/`w`/`h` is the box it is drawn in. */
function lineSnapshot(pieces: Piece[]): Snapshot {
  const strings = ['#document', 'DIV', 'SPAN', '#text', '::before', 'block', ...pieces.map((p) => p.text)];
  const names = [0, 1];
  const parents = [-1, 0];
  const values = [-1, -1];
  const layoutNodes: number[] = [];
  const layoutText: number[] = [];
  const boxes: number[][] = [];
  const boxLayout: number[] = [];
  pieces.forEach((p, i) => {
    const text = 6 + i;
    if (p.pseudo) {
      names.push(4);
      parents.push(1);
      values.push(-1);
      layoutNodes.push(names.length - 1);
      layoutText.push(-1); // the pseudo-element's own box carries no text
      layoutNodes.push(names.length - 1);
      layoutText.push(text);
    } else {
      names.push(2, 3);
      parents.push(1, names.length - 1);
      values.push(-1, text);
      layoutNodes.push(names.length - 2, names.length - 1);
      layoutText.push(-1, text);
    }
    boxLayout.push(layoutNodes.length - 1);
    boxes.push([p.x, p.y ?? 0, p.w ?? p.text.length * 10, p.h ?? 20]);
  });
  return {
    strings,
    documents: [
      {
        nodes: { nodeName: names, nodeValue: values, backendNodeId: names.map((_, i) => 100 + i), attributes: names.map(() => []), parentIndex: parents },
        layout: { nodeIndex: layoutNodes, text: layoutText, styles: layoutNodes.map(() => [5]) },
        textBoxes: { layoutIndex: boxLayout, bounds: boxes, start: boxLayout.map(() => 0), length: pieces.map((p) => p.text.length) },
      },
    ],
  };
}
const listedText = (snap: Snapshot): number[] => analyzeSnapshot(snap).filter((c) => c.kind === 'text').map((c) => c.backendNodeId).sort();

test('text in separate block-level boxes drawn side by side reads as one string, so a split email or phone is listed in every part', () => {
  // Two flex items / grid cells / table cells: "joe" at x 0..30, "@example.com" at 30..150, same row.
  assert.deepEqual(listedText(lineSnapshot([{ text: 'joe', x: 0 }, { text: '@example.com', x: 30 }])), [103, 105]);
  // Listed left to right whatever the document order: "@example.com" first in the document, drawn second.
  assert.deepEqual(listedText(lineSnapshot([{ text: '@example.com', x: 30 }, { text: 'joe', x: 0 }])), [103, 105]);
  // A phone number in three cells, with a gap of a few pixels between them.
  assert.deepEqual(listedText(lineSnapshot([{ text: '555', x: 0 }, { text: '123', x: 36 }, { text: '4567', x: 72 }])), [103, 105, 107]);
  // Only the parts of the line that make up the match are listed: a label beside the email is not.
  assert.deepEqual(listedText(lineSnapshot([{ text: 'Mail:', x: 0 }, { text: 'joe', x: 55 }, { text: '@example.com', x: 85 }])), [105, 107]);
});

test('boxes that are not on one line, or are far apart, are not joined', () => {
  assert.deepEqual(listedText(lineSnapshot([{ text: 'joe', x: 0 }, { text: '@example.com', x: 30, y: 25 }])), [], 'the next row, no vertical overlap');
  assert.deepEqual(listedText(lineSnapshot([{ text: 'joe', x: 0 }, { text: '@example.com', x: 300 }])), [], 'a gap of 270 against a 20 high line');
  assert.deepEqual(listedText(lineSnapshot([{ text: 'joe', x: 0 }, { text: '@example.com', x: 30, y: 15 }])), [], 'overlapping by a quarter of the height is a different line');
  assert.deepEqual(listedText(lineSnapshot([{ text: 'Sign', x: 0 }, { text: 'in', x: 40 }])), []);
});

test('a snapshot with no text boxes lists what it did before, and one with too many overlapping boxes is refused', () => {
  const snap = lineSnapshot([{ text: 'joe', x: 0 }, { text: '@example.com', x: 30 }]);
  delete snap.documents[0]!.textBoxes;
  assert.deepEqual(listedText(snap), []);
  const pile = lineSnapshot(Array.from({ length: 3_000 }, (_, i) => ({ text: 'a', x: i * 100 })));
  assert.throws(() => analyzeSnapshot(pile), /too many overlapping text boxes/);
});

test('pseudo-element text (::before / ::after content) is a text candidate on its own and joined to the text beside it', () => {
  assert.deepEqual(listedText(lineSnapshot([{ text: 'joe.reed@example.com', x: 0, pseudo: true }])), [102]);
  assert.deepEqual(listedText(lineSnapshot([{ text: 'joe', x: 0, pseudo: true }, { text: '@example.com', x: 30 }])), [102, 104]);
  assert.deepEqual(listedText(lineSnapshot([{ text: 'Sign in', x: 0, pseudo: true }])), [], 'ordinary pseudo-element text is left alone');
});

test('invisible characters inside an email or number do not hide it', () => {
  for (const mark of ['\u200B', '\u200C', '\u200D', '\u2060', '\uFEFF', '\u00AD']) {
    assert.equal(textIsPii(`joe.reed${mark}@example.com`), true, `U+${mark.charCodeAt(0).toString(16)} in an email`);
    assert.equal(textIsPii(`joe${mark}.reed@exa${mark}mple.com`), true);
    assert.equal(textIsPii(`555${mark}123${mark}4567`), true, `U+${mark.charCodeAt(0).toString(16)} in a number`);
  }
  assert.equal(textIsPii('Sign\u200Bin'), false, 'an invisible character alone is not PII');
  assert.equal(textIsPii(Array.from({ length: 16 }, (_, i) => `w${i}`).join('\u200B')), true, 'long text separated only by zero-width spaces still counts its words');
  // Across the pieces of one line.
  assert.deepEqual(listedText(lineSnapshot([{ text: 'joe\u200B', x: 0 }, { text: '\u200B@example.com', x: 30 }])), [103, 105]);
});

const cp = (n: number): string => String.fromCodePoint(n);
const hex = (ch: string): string => 'U+' + ch.codePointAt(0)!.toString(16).toUpperCase();

test('every class of character that draws nothing is seen through, in an email, a number and across a line', () => {
  const classes: Record<string, string[]> = {
    'bidi isolates': [cp(0x2066), cp(0x2067), cp(0x2068), cp(0x2069), cp(0x061c), cp(0x2065)],
    'deprecated format controls': [cp(0x206a), cp(0x206f)],
    'variation selectors': [cp(0xfe00), cp(0xfe0f), cp(0x180b), cp(0x180d), cp(0x180f), cp(0xe0100)],
    'Khmer and Hangul fillers': [cp(0x17b4), cp(0x17b5), cp(0x115f), cp(0x1160), cp(0x3164), cp(0xffa0)],
    'tag characters': [cp(0xe0001), cp(0xe0020), cp(0xe007f)],
    'musical format controls': [cp(0x1d173), cp(0x1d17a)],
    'control characters': [cp(0x0008), cp(0x0000), cp(0x001f), cp(0x007f), cp(0x0085), cp(0x009f)],
  };
  for (const [name, marks] of Object.entries(classes)) {
    for (const mark of marks) {
      assert.equal(textIsPii(`joe.reed@exam${mark}ple.com`), true, `${name} ${hex(mark)} in an email`);
      assert.equal(textIsPii(`joe.reed${mark}@example.com`), true, `${name} ${hex(mark)} before the @`);
      assert.equal(textIsPii(`5551${mark}234567`), true, `${name} ${hex(mark)} in a number`);
      if (mark !== cp(0x0085)) assert.equal(textIsPii(`555${mark}-${mark}123${mark}-4567`), true, `${name} ${hex(mark)} around separators`);
      assert.equal(textIsPii(`Sign${mark}in`), false, `${name} ${hex(mark)} alone is not PII`);
      // U+0085 is a line break, read as a space (a space beside the @ is a listed residual limit), so it is left out here.
      if (mark !== cp(0x0085)) assert.deepEqual(listedText(lineSnapshot([{ text: `joe${mark}`, x: 0 }, { text: `${mark}@example.com`, x: 30 }])), [103, 105], `${name} ${hex(mark)} across a line`);
    }
  }
  assert.equal(textIsPii(Array.from({ length: 16 }, (_, i) => `w${i}`).join(cp(0x2066))), true, 'long text separated only by bidi isolates still counts its words');
});

test('NBSP, line separators, newlines and fullwidth forms are read as the ASCII they stand for', () => {
  assert.equal(textIsPii('555 123 4567'), true, 'NBSP-separated phone groups');
  assert.equal(textIsPii('555 123 4567'), true, 'figure space and narrow NBSP between groups');
  assert.equal(textIsPii('555　123　4567'), true, 'ideographic space between groups');
  assert.equal(textIsPii('555 123 4567'), true, 'line and paragraph separators between groups');
  assert.equal(textIsPii('555\n123\n4567'), true, 'newlines between groups');
  assert.equal(textIsPii('５５５１２３４５６７'), true, 'fullwidth digits');
  assert.equal(textIsPii('joe.reed＠example.com'), true, 'fullwidth @');
  assert.equal(textIsPii('ｊoe.reed＠example.com'), true, 'fullwidth letters and @');
  assert.equal(textIsPii('joe.reed\n@example.com'), true, 'an email split by a newline inside one text node');
  assert.equal(textIsPii('joe.reed @example.com'), true, 'an email split by U+2028');
  assert.equal(textIsPii('joe.reed@\r\nexample.com'), true, 'an email split by CRLF after the @');
  assert.equal(textIsPii('Order 12 of 40 shipped'), false, 'an NBSP between short numbers is not a phone number');
  assert.equal(textIsPii('Price ４９.９９'), false, 'fullwidth price is left alone');
});

const phoneRe = new RegExp(DIGITS_PATTERN, 'g');
const hasPhone = (t: string): boolean => (t.match(phoneRe) ?? []).length > 0;

test('the digits rule catches the common phone shapes', () => {
  for (const t of ['(555) 123-4567', '555.123.4567', '+1 (555) 123-4567', '(555)123-4567', '(555) 1234567', '555-123-4567', '555 123 4567', '+44 20 7946 0958', '01.23.45.67.89', '020.7946.0958', '1-800-555-0199', '12345678', 'call (555) 123-4567 today']) {
    assert.equal(hasPhone(t), true, t);
    assert.equal(textIsPii(t), true, t);
  }
});

test('the digits rule leaves ordinary short numbers alone', () => {
  for (const t of ['$1,299.99', '2024', '12.50', '3.14159', '1,234,567', '1.2.3', 'v10.5.2', '10.29.2026', '29.10.2026', '(2024)', '(see 12) 345', '555-1234', '1234567', '12:30:45', '192.168.1.1', '1.234.567', '2024-10', '100%', '€ 4.250,00']) {
    assert.equal(hasPhone(t), false, t);
    assert.equal(textIsPii(t), false, t);
  }
  assert.equal(new RegExp(EMAIL_PATTERN).test('ordinary words'), false);
});

test('a hung page: the batches after the first failed one are not sent, and the scan still refuses', async () => {
  const snap = snapshot();
  const doc = snap.documents[0]!;
  const n = 500;
  doc.nodes = { nodeName: Array(n).fill(3), nodeValue: Array(n).fill(-1), backendNodeId: Array.from({ length: n }, (_, i) => i), attributes: Array(n).fill([]) };
  doc.layout = { nodeIndex: Array.from({ length: n }, (_, i) => i), text: Array(n).fill(-1) };
  let quadCalls = 0;
  const dbg: Fake = {
    isAttached: () => false,
    attach: () => {},
    detach: () => {},
    sendCommand: async (method) => {
      if (method === 'DOMSnapshot.captureSnapshot') return snap;
      quadCalls++;
      throw new Error('hung');
    },
  };
  const scan = await openCdpSession(withDebugger(dbg))!.scan(crop);
  assert.ok(scan, 'a failed location is reported, not thrown');
  assert.ok(scan!.unscannable.length > 0, 'the page is still refused');
  assert.equal(quadCalls, 60, `only the first batch of 60 was asked, got ${quadCalls}`);
});
