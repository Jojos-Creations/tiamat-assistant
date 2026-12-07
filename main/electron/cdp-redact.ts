/**
 * The main process's own read of what a page shows, for the `look` action's redaction (addons/assistant/main/electron/look.ts).
 *
 * A page script cannot see into a CLOSED shadow root, so any scan made by script has a hole there that no
 * heuristic fully closes. The Chrome DevTools protocol is not subject to that: DOMSnapshot.captureSnapshot reports every
 * laid-out node with its rendered text across shadow roots (closed ones too) and every frame in the same process, and
 * DOM.getContentQuads maps any such node (whatever shadow root or frame it is in, scaled or rotated or not) to a quad in the
 * top page's viewport. So the main process, not the page, decides what gets blacked out:
 *   - every rendered text node matching the PII rules (the same EMAIL/DIGITS/long-text rules as the page scan),
 *   - every input, textarea and select (a collapsed select shows its chosen option as text no page script can place),
 *     and every img except the one a look was asked for (matched by ref AND box, as in the page scan),
 * and it reports as unscannable any frame owner overlapping the crop whose document the snapshot does not hold (a frame
 * from another site lives in another process and is not in it).
 *
 * This runs in ADDITION to the page scan (a union), and fails closed: if the debugger cannot be attached (another client
 * holds it), a command fails or times out, or the page is too big to list, `scan` returns null and nothing is sent.
 */

import type { WebContents } from 'electron';
import { DIGITS_PATTERN, EMAIL_PATTERN, INVISIBLE_PATTERN, LONGTEXT_MIN_WORDS, normalizeForMatch, type PrivatePattern } from './redact-patterns.js';
import type { Rect, SpareElement } from './redact-geometry.js';

const PROTOCOL_VERSION = '1.3';
/** One protocol command has to be quick; a page that cannot be listed in this long is treated as unreadable. */
const COMMAND_TIMEOUT_MS = 8_000;
/** More laid-out candidates than this and the page is refused rather than half-read. */
const MAX_CANDIDATES = 4_000;
const QUAD_BATCH = 60;

/** The parts of a DOMSnapshot.captureSnapshot response used here (see the DevTools protocol docs). */
export interface SnapshotDocument {
  nodes: {
    nodeName: number[];
    nodeValue: number[];
    backendNodeId: number[];
    attributes: number[][];
    /** Index of each node's parent node (-1 for the root); how a text node finds the block it is laid out in. */
    parentIndex?: number[];
    contentDocumentIndex?: { index: number[]; value: number[] };
  };
  /** `styles` (when computed styles were asked for, display first) is aligned with `nodeIndex`: per laid-out node, string indexes. */
  layout: { nodeIndex: number[]; text: number[]; styles?: number[][] };
  /**
   * One entry per line fragment of drawn text: which layout node it belongs to (an index into `layout`), the box it is drawn in
   * (x, y, width, height, all in the one unit of this document), and which part of that layout node's text it shows.
   * How text split across block-level siblings (flex items, grid cells, floats, table cells) that sit on one visual line is found.
   */
  textBoxes?: { layoutIndex: number[]; bounds: number[][]; start: number[]; length: number[] };
}
export interface Snapshot {
  documents: SnapshotDocument[];
  strings: string[];
}

export type Candidate =
  /** A rendered text node matching the PII rules: black out where it is drawn. */
  | { kind: 'text'; backendNodeId: number }
  /** An input, textarea, select or img: black out its box (an img unless it is the spared one). */
  | { kind: 'box'; backendNodeId: number; tag: string; ref: string | null; look?: string | null }
  /** A frame owner whose document is not in the snapshot: unscannable if it overlaps the crop. */
  | { kind: 'frame'; backendNodeId: number; tag: string };

const BOX_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT', 'IMG']);
const FRAME_TAGS = new Set(['IFRAME', 'FRAME', 'OBJECT', 'EMBED']);

/** True if `text` holds anything the PII rules black out, or anything `extra` (a private page's own patterns) matches. The same patterns the page scan interpolates. */
export function textIsPii(raw: string, extra: readonly PrivatePattern[] = []): boolean {
  // Read the text the way it is drawn: characters that draw nothing are removed (a zero-width space or bidi isolate inside
  // an address defeats the pattern, not the eye), NBSP and line breaks become a space, fullwidth digits and @ become ASCII
  // (normalizeForMatch). An email is also tried with line breaks dropped, since a newline inside an address reads as it continuing.
  // For the word count an invisible character stands for a space, which can only count more words.
  const text = normalizeForMatch(raw);
  if (!text.trim()) return false;
  if (new RegExp(EMAIL_PATTERN).test(text) || new RegExp(EMAIL_PATTERN).test(normalizeForMatch(raw, true))) return true;
  if (new RegExp(DIGITS_PATTERN).test(text) || extra.some((p) => new RegExp(p.source, p.flags).test(text))) return true;
  return raw.replace(new RegExp(INVISIBLE_PATTERN, 'gu'), ' ').trim().split(/\s+/).length > LONGTEXT_MIN_WORDS;
}

/** More pairs of text boxes than this are compared and the page is refused rather than half-read (a pathological pile of overlapping boxes). */
const MAX_LINE_COMPARISONS = 4_000_000;
/** Two text boxes are on one visual line when they share at least this much of the shorter one's height. */
const LINE_MIN_OVERLAP = 0.5;

/**
 * The text nodes (by backendNodeId) whose text, read along one visual line, holds an email or a phone number although no
 * single node does. Text boxes are put on a line when their vertical extents overlap and they are horizontally adjacent
 * (within about 1em, taken as the shorter box's height), whatever their markup: block-level flex items, grid cells, floats and
 * table cells that sit side by side read as one string. Each line is joined left to right with no separator (a gap may or may not hide a space; the digit rule
 * allows a space anyway), and a node is listed when its part of the line overlaps a match. Over-listing is the safe side.
 * Throws when the page has too many overlapping boxes to compare (the caller fails closed).
 */
function linePii(doc: SnapshotDocument, isText: (layoutIndex: number) => boolean, str: (i: number | undefined) => string, extra: readonly PrivatePattern[]): Set<number> {
  const hits = new Set<number>();
  const tb = doc.textBoxes;
  if (!tb) return hits;
  interface Piece { x: number; y: number; w: number; h: number; text: string; node: number }
  const pieces: Piece[] = [];
  for (let k = 0; k < tb.layoutIndex.length; k++) {
    const li = tb.layoutIndex[k]!;
    const b = tb.bounds[k];
    if (!b || b.length < 4 || b.some((v) => !Number.isFinite(v)) || b[2]! <= 0 || b[3]! <= 0 || !isText(li)) continue;
    const full = str(doc.layout.text[li]);
    const start = tb.start[k] ?? 0;
    pieces.push({ x: b[0]!, y: b[1]!, w: b[2]!, h: b[3]!, text: normalizeForMatch(full.slice(start, start + (tb.length[k] ?? full.length))), node: doc.nodes.backendNodeId[doc.layout.nodeIndex[li]!]! });
  }
  // Union-find over the pieces, sweeping down the page so only boxes whose vertical extents can overlap are compared.
  const order = pieces.map((_, i) => i).sort((a, b) => pieces[a]!.y - pieces[b]!.y);
  const root = pieces.map((_, i) => i);
  const find = (i: number): number => {
    while (root[i] !== i) {
      root[i] = root[root[i]!]!;
      i = root[i]!;
    }
    return i;
  };
  let comparisons = 0;
  for (let oi = 0; oi < order.length; oi++) {
    const a = pieces[order[oi]!]!;
    for (let oj = oi + 1; oj < order.length; oj++) {
      const b = pieces[order[oj]!]!;
      if (b.y >= a.y + a.h) break;
      if (++comparisons > MAX_LINE_COMPARISONS) throw new Error('too many overlapping text boxes to group into lines');
      const overlap = Math.min(a.y + a.h, b.y + b.h) - b.y;
      const shorter = Math.min(a.h, b.h);
      if (overlap < shorter * LINE_MIN_OVERLAP) continue;
      const gap = Math.max(a.x, b.x) - Math.min(a.x + a.w, b.x + b.w);
      if (gap > shorter) continue;
      root[find(order[oi]!)] = find(order[oj]!);
    }
  }
  const lines = new Map<number, Piece[]>();
  for (let i = 0; i < pieces.length; i++) {
    const r = find(i);
    const line = lines.get(r);
    if (line) line.push(pieces[i]!);
    else lines.set(r, [pieces[i]!]);
  }
  for (const line of lines.values()) {
    if (new Set(line.map((p) => p.node)).size < 2) continue;
    line.sort((p, q) => p.x - q.x);
    let joined = '';
    const spans: { from: number; to: number; node: number }[] = [];
    for (const p of line) {
      spans.push({ from: joined.length, to: joined.length + p.text.length, node: p.node });
      joined += p.text;
    }
    for (const { source, flags } of [{ source: EMAIL_PATTERN, flags: '' }, { source: DIGITS_PATTERN, flags: '' }, ...extra]) {
      const re = new RegExp(source, `${flags}g`);
      for (let m = re.exec(joined); m; m = re.exec(joined)) {
        if (m[0].length === 0) {
          re.lastIndex++;
          continue;
        }
        for (const sp of spans) if (sp.from < m.index + m[0].length && sp.to > m.index) hits.add(sp.node);
      }
    }
  }
  return hits;
}

/** The computed style properties asked of the snapshot, in this order (`display` decides which block a text node is in). */
export const COMPUTED_STYLES = ['display'];

/**
 * True for a `display` value that keeps its text in the same line as the surrounding text, so that text it holds can
 * join a PII string begun outside it. An element with no layout box (display: none or contents) is passed through as well.
 */
const isInlineDisplay = (display: string): boolean => display === 'inline' || display.startsWith('inline-') || display === 'contents' || display.startsWith('ruby');

/**
 * Walks every document of the snapshot (the top page, every same-process frame, every shadow root) for what to locate.
 *
 * PII is matched per text node AND per group: the text nodes sharing one nearest block-level ancestor (by the computed
 * `display`), joined in document order. So `<b>joe</b>@example.com` or `555 <span>123</span> 4567`, split by markup
 * across nodes, is caught, and when a group matches every one of its text nodes is listed (over-blackening is the safe side).
 * It is also matched per VISUAL LINE (see `linePii`): `display:flex` items, grid cells, floats and table cells hold their
 * text in separate blocks, yet read as one string when drawn side by side. Pseudo-element text (`::before { content: ... }`) is
 * a text candidate like any text node.
 */
export function analyzeSnapshot(snap: Snapshot, extra: readonly PrivatePattern[] = []): Candidate[] {
  const str = (i: number | undefined): string => (i === undefined || i < 0 ? '' : (snap.strings[i] ?? ''));
  const out: Candidate[] = [];
  for (const doc of snap.documents) {
    const { nodes, layout } = doc;
    const withContent = new Set(nodes.contentDocumentIndex?.index ?? []);
    const displayOf = new Map<number, string>();
    if (layout.styles) for (let li = 0; li < layout.nodeIndex.length; li++) displayOf.set(layout.nodeIndex[li]!, str(layout.styles[li]?.[0]));
    /** The nearest ancestor laid out as a block (not inline); -1 for none, and each node with no parent info is its own group. */
    const blockOf = (ni: number): number => {
      const parents = nodes.parentIndex;
      if (!parents) return -2 - ni;
      let at = parents[ni] ?? -1;
      for (let hops = 0; at >= 0 && hops < 10_000; hops++) {
        const display = displayOf.get(at);
        if (display !== undefined && !isInlineDisplay(display)) return at;
        at = parents[at] ?? -1;
      }
      return -1;
    };
    /**
     * Drawn text: a text node, or a pseudo-element (`::before`, `::after`, `::marker`: the DevTools names begin with `::`)
     * whose layout node carries the text its `content:` draws. A page script cannot read that text at all.
     */
    const isTextLayout = (li: number): boolean => {
      const name = str(nodes.nodeName[layout.nodeIndex[li]!]);
      return name === '#text' || (name.startsWith('::') && str(layout.text[li]) !== '');
    };
    const lineHits = linePii(doc, isTextLayout, str, extra);
    const groups = new Map<number, { layoutText: string; value: string; members: number }>();
    const groupOf: number[] = [];
    for (let li = 0; li < layout.nodeIndex.length; li++) {
      const ni = layout.nodeIndex[li]!;
      if (!isTextLayout(li)) continue;
      const key = blockOf(ni);
      groupOf[li] = key;
      const g = groups.get(key) ?? { layoutText: '', value: '', members: 0 };
      g.layoutText += str(layout.text[li]);
      g.value += str(nodes.nodeValue[ni]);
      g.members++;
      groups.set(key, g);
    }
    const groupIsPii = new Map<number, boolean>();
    for (const [key, g] of groups) groupIsPii.set(key, g.members > 1 && (textIsPii(g.layoutText, extra) || textIsPii(g.value, extra)));
    const listed = new Set<number>();
    for (let li = 0; li < layout.nodeIndex.length; li++) {
      const ni = layout.nodeIndex[li]!;
      const backendNodeId = nodes.backendNodeId[ni]!;
      const name = str(nodes.nodeName[ni]);
      const tag = name.toUpperCase();
      if (isTextLayout(li)) {
        // Both the text as drawn and the node's own value: a page cannot hide a match behind text-transform or whitespace.
        if (listed.has(backendNodeId)) continue;
        if (textIsPii(str(layout.text[li]), extra) || textIsPii(str(nodes.nodeValue[ni]), extra) || groupIsPii.get(groupOf[li]!) || lineHits.has(backendNodeId)) {
          listed.add(backendNodeId);
          out.push({ kind: 'text', backendNodeId });
        }
      } else if (BOX_TAGS.has(tag)) {
        let ref: string | null = null;
        let look: string | null = null;
        const attrs = nodes.attributes[ni] ?? [];
        for (let a = 0; a + 1 < attrs.length; a += 2) {
          if (str(attrs[a]) === 'data-sb-ref') ref = str(attrs[a + 1]);
          else if (str(attrs[a]) === 'data-sb-look') look = str(attrs[a + 1]);
        }
        out.push({ kind: 'box', backendNodeId, tag, ref, ...(look !== null ? { look } : {}) });
      } else if (FRAME_TAGS.has(tag) && !withContent.has(ni)) {
        out.push({ kind: 'frame', backendNodeId, tag });
      }
    }
  }
  return out;
}

/** The axis-aligned box around a quad (8 numbers: four x,y corners). A rotated node is covered by its bounding box. */
export function quadBox(q: number[]): Rect | null {
  if (q.length < 8 || q.some((v) => !Number.isFinite(v))) return null;
  const xs = [q[0]!, q[2]!, q[4]!, q[6]!];
  const ys = [q[1]!, q[3]!, q[5]!, q[7]!];
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

const intersects = (a: Rect, b: Rect): boolean => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
const sameBox = (a: Rect, b: Rect): boolean =>
  Math.abs(a.x - b.x) < 1.5 && Math.abs(a.y - b.y) < 1.5 && Math.abs(a.width - b.width) < 1.5 && Math.abs(a.height - b.height) < 1.5;

export interface CdpScan {
  /** Top-page viewport rects (CSS px) to black out. */
  rects: Rect[];
  /** What overlaps the crop but cannot be read; any entry means nothing is sent. */
  unscannable: string[];
}

/** Turns candidates and their located boxes into rects and unscannable reasons. `boxesOf` returns the boxes of a node, or null if it cannot be located. */
export function resolveCandidates(candidates: Candidate[], boxesOf: (c: Candidate) => Rect[] | null, crop: Rect, spare?: SpareElement): CdpScan {
  const rects: Rect[] = [];
  const unscannable: string[] = [];
  let spared = false;
  for (const c of candidates) {
    const boxes = boxesOf(c);
    if (boxes === null) {
      unscannable.push('something on the page could not be located');
      continue;
    }
    for (const box of boxes) {
      if (box.width <= 0 || box.height <= 0 || !intersects(box, crop)) continue;
      if (c.kind === 'frame') unscannable.push(`an embedded ${c.tag.toLowerCase()} that cannot be read`);
      else if (c.kind === 'box' && c.tag === 'IMG' && spare && !spared && (c.ref === spare.ref || c.look === spare.ref) && sameBox(box, spare.rect)) spared = true;
      else rects.push(box);
    }
  }
  return { rects, unscannable };
}

export interface CdpSession {
  /** Reads the page and says what to black out; null when it could not be read (fail closed). */
  scan(crop: Rect, spare?: SpareElement, extra?: readonly PrivatePattern[]): Promise<CdpScan | null>;
  /** Detaches, if this session attached. Never throws. */
  close(): void;
}

const withTimeout = <T>(p: Promise<T>, what: string): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${what} timed out`)), COMMAND_TIMEOUT_MS);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });

/**
 * Attaches the debugger to `wc` (or, if this app's own session already holds it, as device emulation's does on a
 * panel, shares that one and leaves it attached). Returns null if it cannot attach, e.g. DevTools or another client has it.
 */
export function openCdpSession(wc: WebContents): CdpSession | null {
  const dbg = wc.debugger;
  let attachedHere = false;
  try {
    if (!dbg.isAttached()) {
      dbg.attach(PROTOCOL_VERSION);
      attachedHere = true;
    }
  } catch (err) {
    console.warn(`[cdp-redact] cannot attach the debugger: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
  const send = <T>(method: string, params?: object): Promise<T> => withTimeout(dbg.sendCommand(method, params) as Promise<T>, method);
  return {
    async scan(crop, spare, extra = []) {
      try {
        const snap = await send<Snapshot>('DOMSnapshot.captureSnapshot', { computedStyles: COMPUTED_STYLES });
        const candidates = analyzeSnapshot(snap, extra);
        if (candidates.length > MAX_CANDIDATES) {
          console.warn(`[cdp-redact] failing closed: ${candidates.length} candidates is too many to place`);
          return null;
        }
        const located = new Map<Candidate, Rect[] | null>();
        // One failed or timed-out command already means the page is refused, so the batches after it are not sent (each would
        // otherwise wait out its own timeout on a hung page); the candidates never asked about stay unlocated, which refuses.
        let failed = false;
        for (let i = 0; i < candidates.length && !failed; i += QUAD_BATCH) {
          await Promise.all(
            candidates.slice(i, i + QUAD_BATCH).map(async (c) => {
              try {
                const { quads } = await send<{ quads: number[][] }>('DOM.getContentQuads', { backendNodeId: c.backendNodeId });
                const boxes = quads.map(quadBox);
                located.set(c, boxes.some((b) => b === null) ? null : (boxes as Rect[]));
              } catch {
                failed = true;
                located.set(c, null);
              }
            }),
          );
        }
        return resolveCandidates(candidates, (c) => located.get(c) ?? null, crop, spare);
      } catch (err) {
        console.warn(`[cdp-redact] failing closed: ${err instanceof Error ? err.message : String(err)}`);
        return null;
      }
    },
    close() {
      if (!attachedHere) return;
      try {
        dbg.detach();
      } catch {
        // already detached (the page went away): nothing to release
      }
    },
  };
}
