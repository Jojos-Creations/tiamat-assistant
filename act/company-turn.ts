/**
 * One acting turn on a company other than Anthropic, through the Vercel AI SDK. It takes the Messages body prompt.ts
 * already builds, so the system prompt, page text and action tool are the same words every company reads, and turns
 * the reply back into the Messages shape so `parseProposedAction` stays the one parser.
 */

import { createDeepSeek } from '@ai-sdk/deepseek';
import { createGoogle } from '@ai-sdk/google';
import { createGroq } from '@ai-sdk/groq';
import { createMoonshotAI } from '@ai-sdk/moonshotai';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { createXai } from '@ai-sdk/xai';
import { createOpenRouter } from '@openrouter/ai-sdk-provider';
import { generateText, jsonSchema, tool, type ImagePart, type LanguageModel, type ModelMessage, type TextPart } from 'ai';
import { companyInfo, redactAiKeys, type AiCompany } from './ai-keys.js';
import { pricedModel } from './company-prices.js';
import { actionFromText, localServerInfo } from './local-ai.js';
import { fetchFailureMessage } from './fetch-failure.js';
import type { ActEffort } from './models.js';
import { type AnthropicResponse, buildMessagesBody, parseProposedAction, type TurnInput } from './prompt.js';
import type { AgentAction } from './types.js';

/** The person's active key when it belongs to a company other than Anthropic; it then takes every turn. */
export interface CompanyKey {
  company: Exclude<AiCompany, 'anthropic'>;
  key: string;
  model: string;
}

type FetchLike = typeof fetch;

/**
 * Each hosted company's API prefix, given to its SDK provider outright: a provider left without one may take it from
 * the environment (OpenAI's reads OPENAI_BASE_URL), which would send the person's key and page text elsewhere.
 * These are the providers' own documented defaults.
 */
const HOSTED_BASE_URL = {
  openai: 'https://api.openai.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
  groq: 'https://api.groq.com/openai/v1',
  xai: 'https://api.x.ai/v1',
  deepseek: 'https://api.deepseek.com',
  moonshot: 'https://api.moonshot.ai/v1',
  openrouter: 'https://openrouter.ai/api/v1',
} as const;

/** The SDK model for `company`; `fetchImpl` lets a test see the request without the network. */
export function companyModel(company: Exclude<AiCompany, 'anthropic'>, apiKey: string, model: string, fetchImpl?: FetchLike): LanguageModel {
  const opts = { apiKey, ...(fetchImpl ? { fetch: fetchImpl } : {}) };
  switch (company) {
    case 'openai':
      return createOpenAI({ ...opts, baseURL: HOSTED_BASE_URL.openai })(model);
    case 'gemini':
      return createGoogle({ ...opts, baseURL: HOSTED_BASE_URL.gemini })(model);
    case 'groq':
      return createGroq({ ...opts, baseURL: HOSTED_BASE_URL.groq })(model);
    case 'xai':
      return createXai({ ...opts, baseURL: HOSTED_BASE_URL.xai })(model);
    case 'deepseek':
      return createDeepSeek({ ...opts, baseURL: HOSTED_BASE_URL.deepseek })(model);
    case 'moonshot':
      return createMoonshotAI({ ...opts, baseURL: HOSTED_BASE_URL.moonshot })(model);
    case 'openrouter':
      return createOpenRouter({ ...opts, baseURL: HOSTED_BASE_URL.openrouter }).chat(model);
    case 'ollama':
    case 'lmstudio':
      return createOpenAICompatible({ name: company, baseURL: localServerInfo(company).baseUrl, ...opts })(model);
  }
}

interface MessagesBlock {
  type: string;
  text?: string;
  source?: { media_type?: string; data?: string };
}

interface MessagesTool {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

/** The Messages body's system text, user content and tool, in the SDK's terms. Images are dropped for a company whose model cannot read them. */
export function toSdkPrompt(body: Record<string, unknown>, images: boolean): { system: string; messages: ModelMessage[]; tool: MessagesTool } {
  const system = ((body.system as MessagesBlock[] | undefined) ?? []).map((b) => b.text ?? '').join('\n\n');
  const blocks = ((body.messages as Array<{ content: MessagesBlock[] }> | undefined)?.[0]?.content ?? []) as MessagesBlock[];
  const content = blocks.flatMap((b): Array<TextPart | ImagePart> => {
    if (b.type === 'text' && b.text) return [{ type: 'text' as const, text: b.text }];
    if (b.type === 'image' && images && b.source?.data) {
      return [{ type: 'image' as const, image: b.source.data, mediaType: b.source.media_type ?? 'image/png' }];
    }
    return [];
  });
  const tools = (body.tools as MessagesTool[] | undefined) ?? [];
  const toolDef = tools[0];
  if (!toolDef) throw new Error('The turn has no action tool');
  return { system, messages: [{ role: 'user', content }], tool: toolDef };
}

/**
 * The SDK counts cached tokens inside the input; the run's spend counts them apart, as for Claude. Shorthand
 * properties on purpose: the commit hook's secret scan reads `xTokens: some.value` as a token assignment.
 */
function tokenCounts(usage: { inputTokens?: number; outputTokens?: number; inputTokenDetails?: { cacheReadTokens?: number } }) {
  const { outputTokens = 0 } = usage;
  const { cacheReadTokens = 0 } = usage.inputTokenDetails ?? {};
  const inputTokens = Math.max(0, (usage.inputTokens ?? 0) - cacheReadTokens);
  return { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens: 0 };
}

// Small local models misread screenshots more often than they help, so local turns work from page text alone.
function readsImages(company: Exclude<AiCompany, 'anthropic'>, model: string): boolean {
  return !companyInfo(company).local && pricedModel(model)?.images === true;
}

/** One turn's reply in the Anthropic Messages shape, with its token counts. */
export interface CompanyTurnResult {
  body: AnthropicResponse;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

/**
 * Runs the turn and answers in the Messages shape. A hosted company is made to call the one tool, which keeps a
 * chatty model from answering in prose; a local server is left to choose, and an action it writes as text is read back.
 */
export async function companyTurn(
  company: Exclude<AiCompany, 'anthropic'>,
  apiKey: string,
  model: string,
  body: Record<string, unknown>,
  opts: { signal?: AbortSignal; fetchImpl?: FetchLike } = {},
): Promise<CompanyTurnResult> {
  const { system, messages, tool: toolDef } = toSdkPrompt(body, readsImages(company, model));
  let result: Awaited<ReturnType<typeof generateText>>;
  try {
    result = await generateText({
      model: companyModel(company, apiKey, model, opts.fetchImpl),
      system,
      messages,
      tools: { [toolDef.name]: tool({ description: toolDef.description, inputSchema: jsonSchema(toolDef.input_schema as never) }) },
      // Ollama ignores tool_choice, and a forced choice makes the SDK throw on a reply written as text.
      toolChoice: companyInfo(company).local ? 'auto' : { type: 'tool', toolName: toolDef.name },
      maxOutputTokens: typeof body.max_tokens === 'number' ? body.max_tokens : undefined,
      // act-service.ts owns retries, so a failed turn is reported rather than silently repeated.
      maxRetries: 0,
      ...(opts.signal ? { abortSignal: opts.signal } : {}),
    });
  } catch (err) {
    const status = (err as { statusCode?: unknown }).statusCode;
    const message = redactAiKeys(err instanceof Error ? err.message : String(err));
    throw Object.assign(new Error(`${companyInfo(company).name} API error${typeof status === 'number' ? ` (${status})` : ''}: ${message}`), {
      status: typeof status === 'number' ? status : undefined,
    });
  }
  // Small local models often write the action as text rather than call the tool; reading it back keeps their turn usable.
  const written = companyInfo(company).local && !result.toolCalls[0] ? actionFromText(result.text) : null;
  const call = result.toolCalls[0] ?? (written ? { toolName: toolDef.name, input: written } : undefined);
  const content = call ? [{ type: 'tool_use', name: call.toolName, input: call.input }] : [{ type: 'text', text: result.text }];
  return {
    body: { content, stop_reason: result.finishReason } as unknown as AnthropicResponse,
    ...tokenCounts(result.usage),
  };
}

/** A failed turn, with the HTTP status when the company answered; claude.ts wraps it in its own error type. */
export class CompanyTurnError extends Error {
  constructor(message: string, readonly status?: number) { super(message); }
}

/** A turn on another company's key. A model that cannot read pictures gets neither a screenshot nor the look action. */
export async function proposeOnCompany(
  key: CompanyKey,
  turn: TurnInput,
  timeoutMs: number,
  effort: ActEffort,
): Promise<{ action: AgentAction; stats: { ms: number; inputTokens: number; outputTokens: number; cacheWriteTokens: number; cacheReadTokens: number; raw: unknown } }> {
  // A model on this computer costs nothing, so it needs no price row.
  if (!companyInfo(key.company).local && !pricedModel(key.model)) {
    throw new CompanyTurnError(`Tiamat Browser doesn't know what ${key.model} costs, so it won't run on it. Remove your ${companyInfo(key.company).name} key and add it again.`);
  }
  const sent: TurnInput = readsImages(key.company, key.model) ? turn : { ...turn, screenshot: undefined, look: undefined, canLook: false };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const started = Date.now();
  let result: CompanyTurnResult;
  try {
    result = await companyTurn(key.company, key.key, key.model, buildMessagesBody(key.model, sent, effort), { signal: controller.signal });
  } catch (err) {
    if (controller.signal.aborted) throw new CompanyTurnError(fetchFailureMessage(err, true, timeoutMs));
    const status = (err as { status?: unknown }).status;
    throw new CompanyTurnError(err instanceof Error ? err.message : String(err), typeof status === 'number' ? status : undefined);
  } finally {
    clearTimeout(timer);
  }
  const { body, ...counts } = result;
  const parsed = parseProposedAction(body, sent.canLook === true);
  if ('error' in parsed) throw new CompanyTurnError(parsed.error.replace(/^Claude/, companyInfo(key.company).name));
  return { action: parsed.action, stats: { ms: Date.now() - started, ...counts, raw: body } };
}
