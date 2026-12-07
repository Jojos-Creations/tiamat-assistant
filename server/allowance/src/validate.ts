/**
 * The only request shape a funded turn accepts. Anything else is refused, never forwarded: the server builds the
 * prompt, the tool, the model and the token limit itself, so the endpoint cannot be used as a general Claude API.
 */

import type { TurnInput } from '../../../act/prompt.js';
import type { ActionDigest, AgentAction, DigestElement } from '../../../act/types.js';
import { OPEN_PAGES_MAX_CHARS } from '../../../act/open-pages.js';
import { RECENT_RUNS_MAX_CHARS } from '../../../act/recent-runs.js';
import { TAG_VALUE, type TurnTags } from '../../../act/fence.js';

/** The shape of a run id this server hands out; anything else names no run. */
export const RUN_ID = /^[A-Za-z0-9-]{8,64}$/;

export const LIMITS = {
  goal: 2_000,
  lastError: 1_000,
  url: 4_000,
  title: 500,
  excerpt: 4_000,
  elements: 600,
  outline: 100,
  /** The text a `read` returns, and a remark about what the last action did. */
  note: 6_000,
  /** The other pages open in the run's workspace: six short excerpts. */
  openPages: OPEN_PAGES_MAX_CHARS,
  /** The Assistant's last three runs: goals, endings and answers. */
  recentRuns: RECENT_RUNS_MAX_CHARS,
  elementText: 1_000,
  history: 60,
  actionValue: 4_000,
  labels: 60,
  // About 1.5 MB of PNG each.
  imageBase64: 2_000_000,
  // Every string outside the images together; keeps a prompt near 25k tokens, far under Haiku's 100k price step.
  text: 120_000,
  /** What a proposed `done` answer may carry back. */
  answer: 2_000,
} as const;

export interface FundedTurnRequest {
  runId: string;
  fallback: boolean;
  turn: TurnInput;
}

export class InvalidRequest extends Error {}

type Obj = Record<string, unknown>;

function obj(v: unknown, what: string, keys: readonly string[]): Obj {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new InvalidRequest(`${what} must be an object`);
  for (const k of Object.keys(v)) if (!keys.includes(k)) throw new InvalidRequest(`${what} has an unexpected field: ${k}`);
  return v as Obj;
}

class Budget {
  used = 0;
  str(v: unknown, what: string, max: number, optional = false): string | undefined {
    if (v === undefined && optional) return undefined;
    if (typeof v !== 'string') throw new InvalidRequest(`${what} must be a string`);
    if (v.length > max) throw new InvalidRequest(`${what} is too long`);
    this.used += v.length;
    if (this.used > LIMITS.text) throw new InvalidRequest('the turn is too large');
    return v;
  }
}

function bool(v: unknown, what: string, optional = false): boolean | undefined {
  if (v === undefined && optional) return undefined;
  if (typeof v !== 'boolean') throw new InvalidRequest(`${what} must be true or false`);
  return v;
}

function png(v: unknown, what: string): string {
  if (typeof v !== 'string' || v.length > LIMITS.imageBase64) throw new InvalidRequest(`${what} must be a PNG under the size limit`);
  // Base64 of the PNG signature.
  if (!v.startsWith('iVBORw0KGgo') || !/^[A-Za-z0-9+/]+=*$/.test(v)) throw new InvalidRequest(`${what} must be a base64 PNG`);
  return v;
}

const ELEMENT_KEYS = ['ref', 'role', 'name', 'value', 'visible', 'enabled', 'secret', 'href', 'state', 'section', 'row', 'unlabelled', 'picture', 'frame', 'reveal'] as const;
const ACTION_KEYS = ['type', 'ref', 'value', 'actor', 'secret'] as const;
const ACTION_TYPES = ['click', 'fill', 'select', 'submit', 'navigate', 'scroll', 'look', 'read', 'pin', 'spread', 'done', 'stuck'];

function element(v: unknown, b: Budget): DigestElement {
  const e = obj(v, 'element', ELEMENT_KEYS);
  const n = LIMITS.elementText;
  const out: DigestElement = {
    ref: b.str(e.ref, 'element ref', 64)!,
    role: b.str(e.role, 'element role', 64)!,
    name: b.str(e.name, 'element name', n)!,
    visible: bool(e.visible, 'element visible')!,
    enabled: bool(e.enabled, 'element enabled')!,
  };
  for (const k of ['value', 'href', 'state', 'section', 'row', 'frame', 'reveal'] as const) {
    const s = b.str(e[k], `element ${k}`, k === 'href' ? LIMITS.url : n, true);
    if (s !== undefined) out[k] = s;
  }
  for (const k of ['secret', 'unlabelled', 'picture'] as const) {
    const f = bool(e[k], `element ${k}`, true);
    if (f !== undefined) out[k] = f;
  }
  return out;
}

function action(v: unknown, b: Budget): AgentAction {
  const a = obj(v, 'history entry', ACTION_KEYS);
  if (typeof a.type !== 'string' || !ACTION_TYPES.includes(a.type)) throw new InvalidRequest('history entry has an unknown type');
  const out: AgentAction = { type: a.type as AgentAction['type'] };
  const ref = b.str(a.ref, 'history ref', 64, true);
  if (ref !== undefined) out.ref = ref;
  const value = b.str(a.value, 'history value', LIMITS.actionValue, true);
  if (value !== undefined) out.value = value;
  if (a.actor !== undefined) {
    if (a.actor !== 'human') throw new InvalidRequest('history actor must be "human"');
    out.actor = 'human';
  }
  const secret = bool(a.secret, 'history secret', true);
  if (secret !== undefined) out.secret = secret;
  return out;
}

function list(v: unknown, what: string, max: number): unknown[] {
  if (!Array.isArray(v)) throw new InvalidRequest(`${what} must be a list`);
  if (v.length > max) throw new InvalidRequest(`${what} has too many entries`);
  return v;
}

function tags(v: unknown): TurnTags {
  const t = obj(v, 'tags', ['page', 'context']);
  for (const k of ['page', 'context'] as const) {
    const value = t[k];
    if (typeof value !== 'string' || !TAG_VALUE.test(value)) throw new InvalidRequest(`tags ${k} must be 24 lower-case hex characters`);
  }
  return { page: t.page as string, context: t.context as string };
}

/** Parses a funded turn, rebuilding every field from scratch so nothing the client added survives. */
export function parseFundedTurn(raw: unknown): FundedTurnRequest {
  const r = obj(raw, 'request', ['runId', 'fallback', 'turn']);
  if (typeof r.runId !== 'string' || !RUN_ID.test(r.runId)) throw new InvalidRequest('runId is missing or malformed');
  const fallback = bool(r.fallback, 'fallback')!;
  const t = obj(r.turn, 'turn', ['goal', 'digest', 'history', 'lastError', 'note', 'screenshot', 'look', 'canLook', 'base', 'baseText', 'openPages', 'recentRuns', 'tags']);
  const b = new Budget();

  const d = obj(t.digest, 'digest', ['url', 'title', 'excerpt', 'outline', 'elements']);
  const digest: ActionDigest = {
    url: b.str(d.url, 'digest url', LIMITS.url)!,
    title: b.str(d.title, 'digest title', LIMITS.title)!,
    excerpt: b.str(d.excerpt, 'digest excerpt', LIMITS.excerpt)!,
    elements: list(d.elements, 'digest elements', LIMITS.elements).map((e) => element(e, b)),
  };
  if (d.outline !== undefined) digest.outline = list(d.outline, 'digest outline', LIMITS.outline).map((h) => b.str(h, 'digest outline entry', LIMITS.title)!);

  const turn: TurnInput = {
    goal: b.str(t.goal, 'goal', LIMITS.goal)!,
    digest,
    history: list(t.history, 'history', LIMITS.history).map((a) => action(a, b)),
  };
  const lastError = b.str(t.lastError, 'lastError', LIMITS.lastError, true);
  if (lastError !== undefined) turn.lastError = lastError;
  const note = b.str(t.note, 'note', LIMITS.note, true);
  if (note !== undefined) turn.note = note;
  const openPages = b.str(t.openPages, 'openPages', LIMITS.openPages, true);
  if (openPages !== undefined) turn.openPages = openPages;
  const recentRuns = b.str(t.recentRuns, 'recentRuns', LIMITS.recentRuns, true);
  if (recentRuns !== undefined) turn.recentRuns = recentRuns;
  if (t.base !== undefined) turn.base = list(t.base, 'base elements', LIMITS.elements).map((e) => element(e, b));
  if (t.baseText !== undefined) {
    const x = obj(t.baseText, 'base text', ['title', 'excerpt', 'outline']);
    turn.baseText = { title: b.str(x.title, 'base title', LIMITS.title)!, excerpt: b.str(x.excerpt, 'base excerpt', LIMITS.excerpt)! };
    if (x.outline !== undefined) turn.baseText.outline = list(x.outline, 'base outline', LIMITS.outline).map((h) => b.str(h, 'base outline entry', LIMITS.title)!);
  }
  if (t.tags !== undefined) turn.tags = tags(t.tags);
  const canLook = bool(t.canLook, 'canLook', true);
  if (canLook !== undefined) turn.canLook = canLook;

  if (t.screenshot !== undefined) {
    const s = obj(t.screenshot, 'screenshot', ['base64', 'labels']);
    turn.screenshot = {
      base64: png(s.base64, 'screenshot'),
      labels: list(s.labels, 'screenshot labels', LIMITS.labels).map((l) => {
        const o = obj(l, 'screenshot label', ['label', 'ref']);
        if (typeof o.label !== 'number' || !Number.isInteger(o.label)) throw new InvalidRequest('screenshot label must be a whole number');
        return { label: o.label, ref: b.str(o.ref, 'screenshot label ref', 64)! };
      }),
    };
  }
  if (t.look !== undefined) {
    const l = obj(t.look, 'look', ['ref', 'name', 'base64']);
    turn.look = { ref: b.str(l.ref, 'look ref', 64)!, name: b.str(l.name, 'look name', LIMITS.elementText)!, base64: png(l.base64, 'look') };
  }
  return { runId: r.runId, fallback, turn };
}

/** A rough upper bound on a turn's prompt tokens, for reserving budget before the call. */
export function estimateInputTokens(turn: TurnInput): number {
  const images = (turn.screenshot ? 1 : 0) + (turn.look ? 1 : 0);
  // About 3 characters a token for digest text, a flat 2.5k for the system prompt and tool (2k, at the 1.25x price of a
  // cache write), 1.6k per image.
  return Math.ceil(JSON.stringify({ ...turn, screenshot: undefined, look: undefined }).length / 3) + 2_500 + images * 1_600;
}
