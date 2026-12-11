/**
 * How adventures end, so they can be improved: daily totals of anonymous outcomes, and the failure reports people
 * choose to send. An outcome is counted and forgotten, never stored per person; a report is kept for 30 days.
 * Both come signed by a device key the server already knows (one with a guest profile or a sign-in), which only
 * rate-limits them and is not stored with them; the internet address they come from is rate-limited too.
 */

import { constantTimeEqual, hmacHex, MAX_SKEW_MS, verifySigned } from './auth.js';
import type { DeviceOp, DeviceReply } from './devices.js';
import type { DurableObjectNamespace, DurableObjectState, Env } from './env.js';
import { Serial } from './serial.js';
import { ipRegistry } from './signin.js';
import { domainOf, type FailureReport, type Outcome, parseOutcome, parseReport } from '../../../act/outcome.js';

/** Outcomes and reports one device may send per UTC day; an adventure sends one outcome, so this is far above use. */
export const OUTCOMES_PER_DEVICE_PER_DAY = 200;
export const REPORTS_PER_DEVICE_PER_DAY = 10;
/**
 * Outcomes and reports one internet address (an IPv4 address or an IPv6 /64) may send per UTC day, whatever the
 * device keys: a household's few devices stay far below it, and a script cannot add up keys to flood the totals.
 */
export const OUTCOMES_PER_IP_PER_DAY = 500;
export const REPORTS_PER_IP_PER_DAY = 30;
/** Distinct site names counted per day; the rest are counted together, so the table stays small. */
export const MAX_DOMAINS_PER_DAY = 3_000;
/** Distinct outcome rows per day, which a client making up app versions could otherwise grow without end. */
export const MAX_ROWS_PER_DAY = 5_000;
export const REPORT_TTL_MS = 30 * 24 * 3600_000;
export const MAX_REPORTS = 500;
/** A stored report, screenshots included, stays under a Durable Object value's 2 MB limit. */
export const MAX_REPORT_BYTES = 1_900_000;

const DEVICE_KEY = /^[A-Za-z0-9_-]{43}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const REPORT_ID = /^[A-Za-z0-9_-]{22}$/;

function json(status: number, body: unknown): Response {
  return Response.json(body, { status });
}

async function call<T>(ns: DurableObjectNamespace, name: string, op: unknown): Promise<T> {
  const res = await ns.get(ns.idFromName(name)).fetch(new Request('https://do/', { method: 'POST', body: JSON.stringify(op) }));
  return (await res.json()) as T;
}

const today = (now: number) => new Date(now).toISOString().slice(0, 10);

/** Steps in bands, so the totals table stays small and a step count cannot single anyone out. */
export function stepBand(steps: number): string {
  if (steps <= 2) return '0-2';
  if (steps <= 5) return '3-5';
  if (steps <= 10) return '6-10';
  if (steps <= 20) return '11-20';
  return '21+';
}

/** The totals row an outcome adds one to. */
export function outcomeKey(o: Outcome): string {
  return [o.result, o.stuck, o.mode, o.fallback ? 'fallback' : '-', o.lastAction, o.issue, o.wall, o.funded ? 'funded' : 'own-key', o.app, stepBand(o.steps)].join('|');
}

/** Accounts with their own usage row per day; past this, the rest share one row, so the day's object stays small. */
export const MAX_USAGE_ROWS_PER_DAY = 10_000;

/** One account's funded use in one UTC day: adventures started and what their turns cost, in nanodollars. */
export interface UsageRow {
  runs: number;
  nano: number;
  alpha?: boolean;
}

type StatsOp =
  | { op: 'add'; key: string; domainKey?: string }
  | { op: 'read' }
  /** `acct` is the account's keyed hash (usageKey), never the account id. */
  | { op: 'usage'; acct: string; runs: number; nano: number; alpha?: boolean }
  | { op: 'readUsage' };
interface StatsState {
  counts: Record<string, number>;
  domains: Record<string, number>;
}

/** One UTC day's totals, as a Durable Object named by the day. */
export class OutcomeStats {
  private readonly serial = new Serial();

  constructor(private readonly state: DurableObjectState) {}

  async fetch(request: Request): Promise<Response> {
    const op = (await request.json()) as StatsOp;
    return Response.json(await this.serial.run(() => this.apply(op)));
  }

  private async apply(op: StatsOp): Promise<StatsState | Record<string, UsageRow>> {
    if (op.op === 'usage' || op.op === 'readUsage') return this.usage(op);
    const s = (await this.state.storage.get<StatsState>('state')) ?? { counts: {}, domains: {} };
    if (op.op === 'add') {
      const row = op.key in s.counts || Object.keys(s.counts).length < MAX_ROWS_PER_DAY ? op.key : '(other)';
      s.counts[row] = (s.counts[row] ?? 0) + 1;
      if (op.domainKey) {
        const known = op.domainKey in s.domains || Object.keys(s.domains).length < MAX_DOMAINS_PER_DAY;
        const key = known ? op.domainKey : `(other)|${op.domainKey.split('|')[1]}`;
        s.domains[key] = (s.domains[key] ?? 0) + 1;
      }
      await this.state.storage.put('state', s);
    }
    return s;
  }

  private async usage(op: Extract<StatsOp, { op: 'usage' | 'readUsage' }>): Promise<Record<string, UsageRow>> {
    const rows = (await this.state.storage.get<Record<string, UsageRow>>('usage')) ?? {};
    if (op.op === 'usage') {
      const key = op.acct in rows || Object.keys(rows).length < MAX_USAGE_ROWS_PER_DAY ? op.acct : '(other)';
      const row = rows[key] ?? { runs: 0, nano: 0 };
      row.runs += op.runs;
      row.nano += op.nano;
      if (op.alpha) row.alpha = true;
      rows[key] = row;
      await this.state.storage.put('usage', rows);
    }
    return rows;
  }
}

/**
 * The name of an account's usage row: a keyed hash, so a reader of the rows who knows an account id (itself a plain
 * hash of a provider id or an address) still cannot find that account's row. Null when STATS_HASH_SECRET is unset.
 */
export async function usageKey(env: Env, accountId: string): Promise<string | null> {
  if (!env.STATS_HASH_SECRET) return null;
  return (await hmacHex(env.STATS_HASH_SECRET, accountId)).slice(0, 16);
}

/** Adds one account's funded use to today's usage rows, so the alpha can measure how much one person uses. */
export async function recordUsage(env: Env, accountId: string, use: { runs: number; nano: number; alpha?: boolean }, now: number): Promise<void> {
  // A lost usage row costs one data point; a throw here would fail the run or hide a turn's result.
  try {
    const acct = await usageKey(env, accountId);
    if (acct === null) {
      console.log(JSON.stringify({ event: 'usage_not_recorded', reason: 'STATS_HASH_SECRET unset' }));
      return;
    }
    await call(env.STATS, `usage:${today(now)}`, { op: 'usage', acct, ...use } satisfies StatsOp);
  } catch (err) {
    console.log(JSON.stringify({ event: 'usage_write_failed', error: String(err) }));
  }
}

interface IndexEntry {
  id: string;
  at: number;
  bytes: number;
  result: string;
  domain?: string;
}

type ReportOp = { op: 'put'; id: string; report: FailureReport; bytes: number; now: number } | { op: 'list'; now: number } | { op: 'get'; id: string; now: number };

/** The failure reports people chose to send, as one Durable Object; each is dropped after REPORT_TTL_MS. */
export class ReportStore {
  private readonly serial = new Serial();

  constructor(private readonly state: DurableObjectState) {}

  async fetch(request: Request): Promise<Response> {
    const op = (await request.json()) as ReportOp;
    return Response.json(await this.serial.run(() => this.apply(op)));
  }

  private async apply(op: ReportOp): Promise<unknown> {
    if (op.op === 'get') {
      const report = await this.state.storage.get<FailureReport & { at: number }>(`report:${op.id}`);
      return report && report.at > op.now - REPORT_TTL_MS ? report : null;
    }
    let index = (await this.state.storage.get<IndexEntry[]>('index')) ?? [];
    const keep = index.filter((e) => e.at > op.now - REPORT_TTL_MS);
    if (op.op === 'put') {
      keep.push({ id: op.id, at: op.now, bytes: op.bytes, result: op.report.result, ...(domainOf(op.report.startUrl) ? { domain: domainOf(op.report.startUrl) } : {}) });
      await this.state.storage.put(`report:${op.id}`, { ...op.report, at: op.now });
    }
    const kept = keep.slice(-MAX_REPORTS);
    for (const e of index) if (!kept.includes(e)) await this.state.storage.delete(`report:${e.id}`);
    if (kept.length !== index.length || op.op === 'put') await this.state.storage.put('index', kept);
    index = kept;
    return op.op === 'put' ? { id: op.id } : index;
  }
}

function parseBody(body: Uint8Array<ArrayBuffer>): Record<string, unknown> | null {
  try {
    const v = JSON.parse(new TextDecoder().decode(body));
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

/**
 * The signing device key, after its signature, the registry's word that it knows the key, its nonce, and the daily
 * quotas for `kind` of its internet address and of the key itself; or the refusal. A key the server never gave a
 * guest profile or a sign-in is refused before anything is written for it, so a made-up key per request counts nothing.
 */
async function admit(request: Request, body: Uint8Array<ArrayBuffer>, env: Env, deviceKey: unknown, kind: 'outcome' | 'report'): Promise<Response | null> {
  if (typeof deviceKey !== 'string' || !DEVICE_KEY.test(deviceKey)) return json(400, { error: `bad_${kind}` });
  const now = Date.now();
  const nonce = await verifySigned(request, body, deviceKey, now);
  if (!nonce) return json(401, { error: 'unsigned' });
  const known = await call<DeviceReply>(env.DEVICES, deviceKey, { op: 'known' } satisfies DeviceOp);
  if (!known.ok || !known.known) return json(403, { error: 'unknown_device' });
  const spent = await call<DeviceReply>(env.DEVICES, deviceKey, { op: 'spendNonce', nonce, forgetAt: now + 2 * MAX_SKEW_MS, now } satisfies DeviceOp);
  if (!spent.ok) return json(401, { error: 'replayed' });
  // The address's own count, in the registry named by its keyed hash, beside the guest profiles it started.
  const ipCap = kind === 'outcome' ? OUTCOMES_PER_IP_PER_DAY : REPORTS_PER_IP_PER_DAY;
  const address = await call<DeviceReply>(env.DEVICES, await ipRegistry(env, request), { op: 'quota', kind, cap: ipCap, now } satisfies DeviceOp);
  if (!address.ok) return json(429, { error: 'too_many_from_ip' });
  const cap = kind === 'outcome' ? OUTCOMES_PER_DEVICE_PER_DAY : REPORTS_PER_DEVICE_PER_DAY;
  const quota = await call<DeviceReply>(env.DEVICES, deviceKey, { op: 'quota', kind, cap, now } satisfies DeviceOp);
  return quota.ok ? null : json(429, { error: quota.reason });
}

/** POST /v1/outcomes: add one finished adventure to today's totals. */
export async function postOutcome(request: Request, body: Uint8Array<ArrayBuffer>, env: Env): Promise<Response> {
  const r = parseBody(body);
  const outcome = parseOutcome(r?.outcome);
  if (!r || !outcome || Object.keys(r).some((k) => k !== 'deviceKey' && k !== 'outcome')) return json(400, { error: 'bad_outcome' });
  const refused = await admit(request, body, env, r.deviceKey, 'outcome');
  if (refused) return refused;
  await call(env.STATS, `outcomes:${today(Date.now())}`, {
    op: 'add',
    key: outcomeKey(outcome),
    ...(outcome.domain ? { domainKey: `${outcome.domain}|${outcome.result}` } : {}),
  } satisfies StatsOp);
  return json(200, { counted: true });
}

/** POST /v1/reports: keep a failure report the person chose to send. */
export async function postReport(request: Request, body: Uint8Array<ArrayBuffer>, env: Env): Promise<Response> {
  if (body.byteLength > MAX_REPORT_BYTES) return json(413, { error: 'too_large' });
  const r = parseBody(body);
  const report = parseReport(r?.report);
  if (!r || !report || Object.keys(r).some((k) => k !== 'deviceKey' && k !== 'report')) return json(400, { error: 'bad_report' });
  const refused = await admit(request, body, env, r.deviceKey, 'report');
  if (refused) return refused;
  const id = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  // The device key is left out: a report says what went wrong, not which machine sent it.
  return json(200, await call(env.REPORTS, 'reports', { op: 'put', id, report, bytes: body.byteLength, now: Date.now() } satisfies ReportOp));
}

/** Days the public success rate covers, and the fewest finished adventures it is shown for, so no one run stands out. */
export const SUCCESS_DAYS = 7;
export const SUCCESS_MIN_ADVENTURES = 25;
const SUCCESS_CACHE_MS = 5 * 60_000;
// Keyed by the binding: run-time settings hand each request its own env object.
const successCache = new WeakMap<object, { at: number; body: unknown }>();

/**
 * How often adventures finish, over the last SUCCESS_DAYS UTC days: `done` against `done` plus `stuck`. A run the
 * person stopped is neither. Only these totals leave the server, and below the minimum none of them does.
 */
export async function successRate(env: Env, now: number): Promise<{ days: number; adventures: number; done: number; rate: number } | { days: number; rate: null }> {
  let done = 0;
  let stuck = 0;
  for (let i = 0; i < SUCCESS_DAYS; i++) {
    const { counts } = await call<StatsState>(env.STATS, `outcomes:${today(now - i * 86_400_000)}`, { op: 'read' } satisfies StatsOp);
    for (const [key, n] of Object.entries(counts)) {
      if (key.startsWith('done|')) done += n;
      else if (key.startsWith('stuck|')) stuck += n;
    }
  }
  const adventures = done + stuck;
  return adventures >= SUCCESS_MIN_ADVENTURES ? { days: SUCCESS_DAYS, adventures, done, rate: done / adventures } : { days: SUCCESS_DAYS, rate: null };
}

/** GET /v1/stats/success: the public success rate, for the app to show testers; no sign-in, and cached for a few minutes. */
export async function readSuccess(env: Env): Promise<Response> {
  const now = Date.now();
  let hit = successCache.get(env.STATS);
  if (!hit || now - hit.at > SUCCESS_CACHE_MS) {
    hit = { at: now, body: await successRate(env, now) };
    successCache.set(env.STATS, hit);
  }
  return Response.json(hit.body, { headers: { 'cache-control': 'public, max-age=300' } });
}

/**
 * GET /v1/stats/outcomes?day=YYYY-MM-DD, /v1/stats/usage?day=YYYY-MM-DD, /v1/stats/reports and /v1/stats/reports/<id>: for TiamatBrowser's own
 * people, with `Authorization: Bearer <STATS_TOKEN>`. Without the secret set, nothing can read them.
 */
export async function readStats(request: Request, env: Env): Promise<Response> {
  const auth = request.headers.get('authorization') ?? '';
  const token = env.STATS_TOKEN ?? '';
  if (token.length < 32 || !constantTimeEqual(auth, `Bearer ${token}`)) return json(401, { error: 'not_allowed' });
  const url = new URL(request.url);
  if (url.pathname === '/v1/stats/outcomes' || url.pathname === '/v1/stats/usage') {
    const day = url.searchParams.get('day') ?? today(Date.now());
    if (!DAY.test(day)) return json(400, { error: 'bad_day' });
    if (url.pathname === '/v1/stats/usage') {
      if (!env.STATS_HASH_SECRET) return json(503, { error: 'stats_hash_secret_unset' });
      return json(200, { day, usage: await call(env.STATS, `usage:${day}`, { op: 'readUsage' } satisfies StatsOp) });
    }
    return json(200, { day, ...(await call<StatsState>(env.STATS, `outcomes:${day}`, { op: 'read' } satisfies StatsOp)) });
  }
  if (url.pathname === '/v1/stats/reports') return json(200, { reports: await call(env.REPORTS, 'reports', { op: 'list', now: Date.now() } satisfies ReportOp) });
  const id = url.pathname.slice('/v1/stats/reports/'.length);
  if (!REPORT_ID.test(id)) return json(404, { error: 'not_found' });
  const report = await call(env.REPORTS, 'reports', { op: 'get', id, now: Date.now() } satisfies ReportOp);
  return report ? json(200, report) : json(404, { error: 'not_found' });
}
