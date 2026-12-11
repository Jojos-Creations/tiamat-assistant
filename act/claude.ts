/**
 * The acting tier's model: Claude proposes one action per turn.
 *
 * Plain `fetch` against the Messages API, no Anthropic SDK. It uses Claude's
 * tool-use for a schema-constrained reply: the one `propose_action` tool is strict and the prompt
 * says to call it, so parsing is a lookup, not a prose search. Either
 * way, apply.ts is the only thing that decides whether the result is safe to
 * run — this module only proposes, and throws rather than second-guessing
 * itself into a fake "stuck" on any transport or parse failure.
 */

import { proposeOnCompany, type CompanyKey } from './company-turn.js';
import { devEnv } from './dev-env.js';
import { fetchFailureMessage } from './fetch-failure.js';
import type { ActionDigest, AgentAction, DigestElement } from './types.js'; import type { PageText } from './page-text.js'; import type { TurnTags } from './fence.js';
import { type ActChoice, type ActEffort, DEFAULT_EFFORT } from './models.js';
import {
  type AnthropicResponse,
  buildMessagesBody,
  DEFAULT_MODEL,
  FALLBACK_MODELS,
  messagesHeaders,
  parseProposedAction,
  type ScreenshotRefLabel,
  type TurnInput,
} from './prompt.js';

/** tools/act-bench sets ACT_EFFORT to measure other effort levels; a packaged app always sends prompt.ts's own. */
function withBenchEffort(body: Record<string, unknown>): Record<string, unknown> {
  const effort = devEnv('ACT_EFFORT');
  if (!effort || !body.output_config) return body;
  return { ...body, output_config: { ...(body.output_config as object), effort } };
}

export { DEFAULT_MODEL, type ScreenshotRefLabel, type TurnInput };

// ANTHROPIC_BASE_URL lets tools/act-bench point the loop at a local stand-in for the API; a packaged app always uses Anthropic's.
// Read on each call, since the add-on says whether it is packaged after this module loads.
const apiUrl = (): string => `${devEnv('ANTHROPIC_BASE_URL') ?? 'https://api.anthropic.com'}/v1/messages`;
// Current models think on every call, so a turn takes longer than it did on Sonnet 5.
const DEFAULT_TIMEOUT_MS = 60_000;

/**
 * `status` is the HTTP status Anthropic's API returned, when this error came
 * from a non-ok response (act-service.ts's turn loop uses it to tell a
 * permanent failure -- bad request, bad/missing key, insufficient credit
 * balance -- from a transient one worth retrying). `undefined` for every
 * other failure mode (a thrown fetch, an unexpected response shape, a
 * timeout) -- those stay retryable, since nothing about them says trying
 * again is futile.
 */
export class ClaudeActionError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.status = status;
  }
}

export interface ClaudeCallStats {
  ms: number;
  /** Input tokens billed at the full price: the part of the prompt Anthropic's cache did not hold. */
  inputTokens: number;
  outputTokens: number;
  /** Prompt tokens written to Anthropic's cache (1.25x the input price) and read from it (0.1x). */
  cacheWriteTokens?: number;
  cacheReadTokens?: number;
  raw: unknown;
}

const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);

/** A funded turn's token counts, as the allowance server reports them. */
export function usageCounts(u: Record<string, unknown>): Omit<ClaudeCallStats, 'ms' | 'raw'> {
  return {
    inputTokens: count(u.inputTokens),
    outputTokens: count(u.outputTokens),
    cacheWriteTokens: count(u.cacheWriteTokens),
    cacheReadTokens: count(u.cacheReadTokens),
  };
}

let lastStats: ClaudeCallStats | null = null;

/** Stats for the most recently completed proposeAction call — feeds the per-turn evidence log. */
export function getLastCallStats(): ClaudeCallStats | null {
  return lastStats;
}

let byokApiKey: string | null = null;

/**
 * Sets or clears (`null`) the person's own Anthropic key, already decrypted by the caller so this module needs no
 * Electron. While set it wins over ANTHROPIC_API_KEY on every turn; a packaged app never reads that variable.
 */
export function setByokApiKey(key: string | null): void {
  byokApiKey = key;
}

let companyKey: CompanyKey | null = null;

/** The Assistant sets this from the keyring beside `setByokApiKey` (assistant-keys.ts); at most one of the two is set. */
export function setCompanyKey(key: CompanyKey | null): void {
  companyKey = key;
}

/** Whether turns run on the person's own key rather than TiamatBrowser's allowance. */
export function usingOwnKey(): boolean {
  return Boolean(companyKey || byokApiKey || devEnv('ANTHROPIC_API_KEY'));
}

let actModel: string | null = null;
let paidAllowance = false;

/** Whether the allowance account has bought tokens; main/electron/allowance-session.ts sets it from the server's answers. */
export function setPaidAllowance(paid: boolean): void {
  paidAllowance = paid;
}

/**
 * Whether the person's Claude model and effort apply: on their own Anthropic key, or with bought tokens. Free and
 * guest runs use the defaults, and another company's key runs the model picked when the key was checked.
 */
export function canChooseActModel(): boolean {
  if (companyKey) return false;
  return usingOwnKey() || paidAllowance;
}

/** The person's model choice from Settings; `null` goes back to ANTHROPIC_MODEL, then the default. */
export function setActModel(model: string | null): void {
  actModel = model;
}

/** The model a turn runs on unless the caller overrides it. */
export function currentActModel(): string {
  if (companyKey) return companyKey.model;
  if (!canChooseActModel()) return DEFAULT_MODEL;
  return actModel || devEnv('ANTHROPIC_MODEL') || DEFAULT_MODEL;
}

let actEffort: ActEffort | null = null;

/** The person's speed/smartness choice from Settings; `null` goes back to the default. */
export function setActEffort(effort: ActEffort | null): void {
  actEffort = effort;
}

export function currentActEffort(): ActEffort {
  if (!canChooseActModel()) return DEFAULT_EFFORT;
  return actEffort ?? DEFAULT_EFFORT;
}

/** What the person chose in Settings, or null when they kept both defaults; the allowance server honours it only for paid accounts. */
export function chosenActChoice(): ActChoice | null {
  if (!actModel && !actEffort) return null;
  return { model: actModel ?? DEFAULT_MODEL, effort: actEffort ?? DEFAULT_EFFORT };
}

/** The model to retry a stuck turn on, or null when `model` has none. */
export function fallbackModelFor(model: string): string | null {
  return FALLBACK_MODELS[model] ?? null;
}

/**
 * A turn paid from the person's allowance on the TiamatBrowser server (server/allowance), used only when there is
 * no key of their own. The server picks the model and builds the request; `fallback` asks for its one stronger
 * retry after a stuck turn. `choice` is the person's model and effort, which the server uses only on an account
 * with bought tokens. `rescue` runs the turn on Sonnet from credits, and the server refuses it without them.
 */
export type FundedTurn = (
  turn: TurnInput,
  opts: { runId: string; mode?: 'fast' | 'accurate'; fallback: boolean; timeoutMs: number; choice?: ActChoice; rescue?: boolean },
) => Promise<{ action: AgentAction; stats: ClaudeCallStats }>;

let fundedTurn: FundedTurn | null = null;

/** Set (or clear) the allowance transport; electron/main.ts sets it while the person is signed in. */
export function setFundedTurn(fn: FundedTurn | null): void {
  fundedTurn = fn;
}

let fundedRunEnd: ((runId: string, finished: boolean) => Promise<void>) | null = null;

/** Set beside the funded turn: tells the allowance server a run is over, so an unfinished paid run gets its credits back. */
export function setFundedRunEnd(fn: ((runId: string, finished: boolean) => Promise<void>) | null): void {
  fundedRunEnd = fn;
}

/** Never fails the run: a lost end only means no credits come back for it. */
export function endFundedRun(runId: string, finished: boolean): void {
  void fundedRunEnd?.(runId, finished).catch(() => {});
}

export interface ProposeActionOptions {
  /** The run this turn belongs to; an allowance-funded turn is billed to that run. */
  runId?: string;
  /** The run's step mode; the allowance server caps the run's calls by it. */
  mode?: 'fast' | 'accurate';
  /** Why the caller's previous proposed action was rejected — fed back as this turn's context. */
  lastError?: string;
  timeoutMs?: number;
  /** Run this call on `model` instead of the configured one. */
  model?: string;
  /** The run finishes a stuck one on Sonnet, paid from credits (allowance turns only). */
  rescue?: boolean;
  /**
   * Screenshot-assisted last-chance turn (act-service.ts, right before it
   * would otherwise resolve 'stuck'): a redacted, cropped screenshot plus the
   * numbered ref-label legend for it. Adds an image content block to the
   * SAME propose_action tool call — no new schema, no new action type. Every
   * label resolves to a ref already in `digest.elements`, so the model must
   * still answer with an ordinary, digest-validated ref.
   */
  screenshot?: {
    base64: string;
    labels: ScreenshotRefLabel[];
  };
  /** Whether the model may answer with a `look` action this turn (the run still has looks left and can take one). Off unless set. */
  canLook?: boolean;
  /**
   * The picture the model asked to look at on its previous turn, cropped to that element with personal text
   * blacked out (main/electron/look.ts). Attached to this turn's message as an image block.
   */
  look?: { ref: string; name: string; base64: string };
  /** What the previous action returned besides moving the page (the text a `read` asked for). Shown for this turn only. */
  note?: string;
  /** The elements of an earlier turn on this page that this turn is described against (TurnInput.base), and the fence tags (TurnInput.tags). */
  base?: DigestElement[]; baseText?: PageText; tags?: TurnTags;
  /** The other pages open in the run's workspace (TurnInput.openPages). */
  openPages?: string;
  /** The Assistant's runs before this one (TurnInput.recentRuns). */
  recentRuns?: string;
}

/**
 * Ask Claude for the single next action toward `goal`, given this turn's
 * digest and the actions taken so far.
 *
 * Throws ClaudeActionError on any missing-key, transport, HTTP, or parse
 * failure. The loop (act-service.ts) treats a throw as a turn failure, never
 * as a proposed "stuck" action — a model that reasons its way to "stuck" is a
 * different, valid outcome from the call itself failing.
 */
export async function proposeAction(
  goal: string,
  digest: ActionDigest,
  history: AgentAction[],
  opts: ProposeActionOptions = {},
): Promise<AgentAction> {
  const turn: TurnInput = {
    goal,
    digest,
    history,
    lastError: opts.lastError,
    screenshot: opts.screenshot,
    look: opts.look,
    note: opts.note,
    canLook: opts.canLook === true,
    ...(opts.openPages ? { openPages: opts.openPages } : {}),
    ...(opts.recentRuns ? { recentRuns: opts.recentRuns } : {}), ...(opts.tags ? { tags: opts.tags } : {}),
    ...(opts.base && opts.base !== digest.elements ? { base: opts.base, ...(opts.baseText ? { baseText: opts.baseText } : {}) } : {}),
  };
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (companyKey) {
    try {
      const { action, stats } = await proposeOnCompany(companyKey, turn, timeoutMs, currentActEffort());
      lastStats = stats;
      return action;
    } catch (err) {
      throw new ClaudeActionError(err instanceof Error ? err.message : String(err), (err as { status?: number }).status);
    }
  }
  const apiKey = byokApiKey || devEnv('ANTHROPIC_API_KEY');
  if (!apiKey) {
    if (!fundedTurn) throw new ClaudeActionError('ANTHROPIC_API_KEY is not set in the environment');
    if (!opts.runId) throw new ClaudeActionError('An allowance turn needs its run id');
    // The only model override act-service makes is the stuck-turn fallback.
    const choice = opts.rescue ? null : chosenActChoice();
    const { action, stats } = await fundedTurn(turn, {
      runId: opts.runId,
      mode: opts.mode,
      fallback: opts.model !== undefined,
      timeoutMs,
      ...(choice ? { choice } : {}),
      ...(opts.rescue ? { rescue: true } : {}),
    });
    lastStats = stats;
    return action;
  }

  const model = opts.model ?? currentActModel();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const started = Date.now();

  try {
    const res = await fetch(apiUrl(), {
      method: 'POST',
      signal: controller.signal,
      headers: { 'x-api-key': apiKey, ...messagesHeaders(model) },
      body: JSON.stringify(withBenchEffort(buildMessagesBody(model, turn, currentActEffort()))),
    });

    const body = (await res.json()) as AnthropicResponse;
    lastStats = {
      ms: Date.now() - started,
      inputTokens: body.usage?.input_tokens ?? 0,
      outputTokens: body.usage?.output_tokens ?? 0,
      cacheWriteTokens: body.usage?.cache_creation_input_tokens ?? 0,
      cacheReadTokens: body.usage?.cache_read_input_tokens ?? 0,
      raw: body,
    };

    if (!res.ok || body.type === 'error') {
      throw new ClaudeActionError(`Claude API error (${res.status}): ${body.error?.message ?? res.statusText}`, res.status);
    }

    const parsed = parseProposedAction(body, turn.canLook === true);
    if ('error' in parsed) throw new ClaudeActionError(parsed.error);
    return parsed.action;
  } catch (err) {
    if (err instanceof ClaudeActionError) throw err;
    throw new ClaudeActionError(fetchFailureMessage(err, controller.signal.aborted, timeoutMs));
  } finally {
    clearTimeout(timer);
  }
}
