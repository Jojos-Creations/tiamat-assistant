/**
 * The app's side of the allowance server (server/allowance): signs each request with this device's key and turns
 * the server's answers into what the acting loop expects from a turn. No Electron import, so tests run it in Node.
 */

import { createHash, type KeyObject, randomBytes, sign } from 'node:crypto';
import { ClaudeActionError, type FundedTurn, usageCounts } from '../../act/claude.js';
import type { ActChoice } from '../../act/models.js';
import type { AgentAction } from '../../act/types.js';
import { SIGN_IN_REQUIRED_MESSAGE } from '../../act/allowance-messages.js';
import { type Credits, creditsOf, NO_CREDITS } from './allowance-credits.js';
import { type AlphaModels, alphaModelsOf } from './allowance-codes.js';

export interface AllowanceClientOptions {
  baseUrl: string;
  sessionToken: string;
  /** This device's Ed25519 private key; the session token names its public half. */
  deviceKey: KeyObject;
  fetchImpl?: typeof fetch;
  /** Told whether the person may pick the model (credits, or the alpha's opened choice), each time the server says. */
  onPaid?: (paid: boolean) => void;
}

/** What a person reads when the server says no. */
const REFUSALS: Readonly<Record<string, string>> = {
  allowance_used: 'Your free adventures are used up.',
  paused: 'Free adventures are paused right now.',
  daily_pool: "Free adventures have reached today's limit. Try again tomorrow.",
  account_daily_cap: "You've reached today's limit for free adventures. Try again tomorrow.",
  run_over: 'This adventure reached its step limit.', run_spend: 'This adventure reached the most one adventure may spend.',
  no_fallback: 'This adventure has no stronger retry left.', paid_daily_cap: "You've reached today's spending limit for credits. Try again tomorrow.", haiku_only: 'Finishing on Sonnet is off for now; every adventure runs on Haiku.', daily_limit: "You've reached your daily limit for credits. Raise it in Settings, under Credits, or try again tomorrow.",
  unknown_run: 'This adventure is no longer open on the server.', paid_tokens_used: 'Your credits are used up.',
  signed_out: 'Sign in again to use free adventures.',
  sign_in_required: SIGN_IN_REQUIRED_MESSAGE,
  too_many_guests: 'Too many people tried adventures from this connection today. Sign in to use them.',
};

/** Local runs remembered for their server run; a run is short, so a few is plenty. */
const MAX_REMEMBERED_RUNS = 20;

const b64url = (b: Buffer) => b.toString('base64url');

export interface SignedRequestOptions {
  baseUrl: string;
  deviceKey: KeyObject;
  /** Absent only for the sign-in request itself, which the device key alone vouches for. */
  sessionToken?: string;
  fetchImpl?: typeof fetch;
}

/** One request to the allowance server, signed by this device: method, path, time, a one-use nonce and the body's hash. */
export async function signedRequest(opts: SignedRequestOptions, method: 'GET' | 'POST', path: string, body: unknown, timeoutMs: number) {
  const bytes = Buffer.from(body === undefined ? '' : JSON.stringify(body));
  const time = String(Date.now());
  const nonce = b64url(randomBytes(18));
  const hash = createHash('sha256').update(bytes).digest('hex');
  const signature = sign(null, Buffer.from(`${method} ${path}\n${time}\n${nonce}\n${hash}`), opts.deviceKey);
  const res = await (opts.fetchImpl ?? fetch)(`${opts.baseUrl}${path}`, {
    method,
    headers: {
      ...(opts.sessionToken ? { authorization: `Bearer ${opts.sessionToken}` } : {}),
      'x-sb-time': time,
      'x-sb-nonce': nonce,
      'x-sb-signature': b64url(signature),
      ...(method === 'POST' ? { 'content-type': 'application/json' } : {}),
    },
    ...(method === 'POST' ? { body: bytes } : {}),
    signal: AbortSignal.timeout(timeoutMs),
  });
  let json: Record<string, unknown> = {};
  try {
    json = (await res.json()) as Record<string, unknown>;
  } catch {
    // A body that is not JSON is reported by status alone.
  }
  return { status: res.status, json };
}

export function createAllowanceClient(opts: AllowanceClientOptions) {
  const serverRuns = new Map<string, string>();

  const request = (method: 'GET' | 'POST', path: string, body: unknown, timeoutMs: number) =>
    signedRequest({ baseUrl: opts.baseUrl, deviceKey: opts.deviceKey, sessionToken: opts.sessionToken, fetchImpl: opts.fetchImpl }, method, path, body, timeoutMs);

  function refusal(status: number, json: Record<string, unknown>): ClaudeActionError {
    const reason = typeof json.error === 'string' ? json.error : '';
    // 422 is the model's own malformed reply: worth retrying, like a local parse failure.
    if (status === 422) return new ClaudeActionError(reason || 'Claude response did not include a propose_action tool call');
    return new ClaudeActionError(REFUSALS[reason] ?? `Allowance server error (${status})`, status);
  }

  const notePaid = (json: Record<string, unknown>) => typeof json.paid === 'boolean' && opts.onPaid?.(json.paid || json.strongModels === true);

  async function serverRunFor(runId: string, mode: 'fast' | 'accurate' | undefined, choice: ActChoice | undefined, timeoutMs: number, rescue?: boolean): Promise<string> {
    const known = serverRuns.get(runId);
    if (known) return known;
    // The server uses the choice only on an account with bought tokens, and says which it used.
    const { status, json } = await request('POST', '/v1/runs', { ...(mode ? { mode } : {}), ...(choice ? { model: choice.model, effort: choice.effort } : {}), ...(rescue ? { rescue } : {}) }, timeoutMs);
    if (status !== 200 || typeof json.runId !== 'string') throw refusal(status, json);
    notePaid(json);
    serverRuns.set(runId, json.runId);
    if (serverRuns.size > MAX_REMEMBERED_RUNS) serverRuns.delete(serverRuns.keys().next().value!);
    return json.runId;
  }

  const fundedTurn: FundedTurn = async (turn, { runId, mode, fallback, timeoutMs, choice, rescue }) => {
    const started = Date.now();
    try {
      const serverRun = await serverRunFor(runId, mode, choice, timeoutMs, rescue);
      const { status, json } = await request('POST', '/v1/turns', { runId: serverRun, fallback, turn }, timeoutMs);
      if (status !== 200) throw refusal(status, json);
      const usage = (json.usage ?? {}) as Record<string, unknown>;
      return {
        action: json.action as AgentAction,
        stats: { ms: Date.now() - started, ...usageCounts(usage), raw: null },
      };
    } catch (err) {
      if (err instanceof ClaudeActionError) throw err;
      throw new ClaudeActionError(err instanceof Error ? err.message : String(err));
    }
  };

  /** Adventures left, credits, whether the person may pick the model and effort, and the alpha's model choice. */
  async function account(): Promise<{ adventuresLeft: number | null; paid: boolean; alpha: boolean } & Credits & AlphaModels> {
    const { status, json } = await request('GET', '/v1/account', undefined, 15_000);
    if (status !== 200) return { adventuresLeft: null, paid: false, alpha: false, ...NO_CREDITS };
    notePaid(json);
    return { adventuresLeft: typeof json.adventuresLeft === 'number' ? json.adventuresLeft : null, paid: json.paid === true, alpha: json.alpha === true, ...creditsOf(json), ...alphaModelsOf(json) };
  }
  const adventuresLeft = async (): Promise<number | null> => (await account()).adventuresLeft;
  /** Tells the server a local run is over; only a run this client started on the server has anything to end. */
  async function endRun(runId: string, finished: boolean): Promise<void> {
    const serverRun = serverRuns.get(runId);
    if (serverRun) await request('POST', '/v1/runs/end', { runId: serverRun, finished }, 10_000);
  }
  return { fundedTurn, adventuresLeft, account, endRun };
}
