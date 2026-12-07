/**
 * Which AI company a pasted key belongs to, worked out from its shape alone with no network call, plus the one
 * read-only request that checks a key works and the redaction that keeps keys out of logs. Pure, so the renderer can
 * light up the company as the key is pasted and the main process can use the same rules.
 *
 * The Anthropic, OpenAI and Google shapes are gitleaks' rules (MIT), config/gitleaks.toml at commit 5f6ec56 of
 * github.com/gitleaks/gitleaks. The other companies publish no fixed length, so they match on prefix only.
 */

import { pickPricedModel } from './company-prices.js';
import { isLocalAiServer, LOCAL_AI_SERVERS, type LocalAiServer } from './local-ai.js';

/** Every company the key box knows. */
export type AiCompany = 'anthropic' | 'openai' | 'gemini' | 'groq' | 'xai' | 'openrouter' | 'deepseek' | 'moonshot' | LocalAiServer;

/** One company the key box offers: its name and how its key is checked. Its models and prices are in addons/assistant/act/company-prices.ts. */
export interface AiCompanyInfo {
  id: AiCompany;
  /** What the company row shows. */
  name: string;
  /** The free, read-only request that tells whether the company accepts a key. Never a chat. */
  check(key: string): { url: string; headers: Record<string, string> };
  /** An AI server on this computer that needs no key; the key box leaves it out of the company row. */
  local?: true;
}

/** The model an Anthropic key runs on until the person picks another. */
export const ANTHROPIC_MODEL = 'claude-haiku-5-5';

const bearer = (url: string) => (key: string) => ({ url, headers: { authorization: `Bearer ${key}` } });

/** In the order the company row shows them. */
export const AI_COMPANIES: readonly AiCompanyInfo[] = [
  {
    id: 'anthropic',
    name: 'Claude',
    check: (key) => ({ url: 'https://api.anthropic.com/v1/models', headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' } }),
  },
  {
    id: 'openai',
    name: 'OpenAI',
    check: bearer('https://api.openai.com/v1/models'),
  },
  {
    id: 'gemini',
    name: 'Gemini',
    check: (key) => ({ url: 'https://generativelanguage.googleapis.com/v1beta/models', headers: { 'x-goog-api-key': key } }),
  },
  {
    id: 'groq',
    name: 'Groq',
    check: bearer('https://api.groq.com/openai/v1/models'),
  },
  {
    id: 'xai',
    name: 'Grok',
    check: bearer('https://api.x.ai/v1/models'),
  },
  // OpenRouter's model list needs no key, so it cannot check one; /key answers 401 for a bad key.
  { id: 'openrouter', name: 'OpenRouter', check: bearer('https://openrouter.ai/api/v1/key') },
  { id: 'deepseek', name: 'DeepSeek', check: bearer('https://api.deepseek.com/models') },
  {
    id: 'moonshot',
    name: 'Moonshot',
    check: bearer('https://api.moonshot.ai/v1/models'),
  },
  ...LOCAL_AI_SERVERS.map(
    (s): AiCompanyInfo => ({ id: s.id, name: s.name, check: () => ({ url: `${s.baseUrl}/models`, headers: {} }), local: true }),
  ),
];

/** The entry for `id`; throws for an id outside {@link AiCompany}. */
export function companyInfo(id: AiCompany): AiCompanyInfo {
  const info = AI_COMPANIES.find((c) => c.id === id);
  if (!info) throw new Error(`Unknown AI company: ${id}`);
  return info;
}

/** True when `value` is one of the {@link AiCompany} ids. */
export function isAiCompany(value: unknown): value is AiCompany {
  return typeof value === 'string' && AI_COMPANIES.some((c) => c.id === value);
}

interface Rule {
  prefix: string;
  companies: AiCompany[];
}

// Longest prefix first: `sk-ant-` and `sk-or-` must never fall through to the bare `sk-` row.
const RULES: Rule[] = [
  { prefix: 'sk-ant-', companies: ['anthropic'] },
  { prefix: 'sk-or-', companies: ['openrouter'] },
  { prefix: 'sk-proj-', companies: ['openai'] },
  { prefix: 'sk-svcacct-', companies: ['openai'] },
  { prefix: 'sk-admin-', companies: ['openai'] },
  { prefix: 'AIza', companies: ['gemini'] },
  { prefix: 'gsk_', companies: ['groq'] },
  { prefix: 'xai-', companies: ['xai'] },
  { prefix: 'sk-', companies: ['openai', 'deepseek', 'moonshot'] },
];

/** The companies a key could belong to, most likely first; empty when its shape says nothing. */
export function detectCompany(key: string): AiCompany[] {
  const k = key.trim();
  const rule = RULES.find((r) => k.startsWith(r.prefix));
  return rule ? [...rule.companies] : [];
}

/**
 * Keys that manage billing or a whole organization rather than run a model. They are refused, because a browser
 * has no reason to hold one.
 */
export function isAdminKey(key: string): boolean {
  const k = key.trim();
  return k.startsWith('sk-ant-admin') || k.startsWith('sk-admin-');
}

/** Exact shapes from gitleaks, used to say a key is certainly whole. */
export const EXACT_SHAPES: ReadonlyArray<{ company: AiCompany; pattern: RegExp }> = [
  { company: 'anthropic', pattern: /^sk-ant-api03-[a-zA-Z0-9_-]{93}AA$/ },
  {
    company: 'openai',
    pattern: /^(?:sk-(?:proj|svcacct|admin)-(?:[A-Za-z0-9_-]{74}|[A-Za-z0-9_-]{58})T3BlbkFJ(?:[A-Za-z0-9_-]{74}|[A-Za-z0-9_-]{58})|sk-[a-zA-Z0-9]{20}T3BlbkFJ[a-zA-Z0-9]{20})$/,
  },
  { company: 'gemini', pattern: /^AIza[\w-]{35}$/ },
];

// Any run that starts like a key, at least 16 characters past the prefix so ordinary words are left alone.
const KEY_LIKE = /\b(?:sk-[A-Za-z0-9_-]{16,}|AIza[\w-]{16,}|gsk_[A-Za-z0-9_-]{16,}|xai-[A-Za-z0-9_-]{16,})/g;

/** Text with anything shaped like an AI key replaced, for logs, error text and reports. */
export function redactAiKeys(text: string): string {
  return text.replace(KEY_LIKE, '[key hidden]');
}

/** The last four characters, which is all the renderer is ever told about a saved key. */
export function lastFour(key: string): string {
  return key.trim().slice(-4);
}

/** What a key check found: the company's model ids, or why it failed in a sentence that never holds the key. */
export type KeyCheck = { ok: true; models: string[] } | { ok: false; reason: 'rejected' | 'unreachable' | 'error'; message: string };

/**
 * One read-only request to the company's fixed host. A 401 or 403 means the company refused the key; anything else
 * that is not a success is reported as a problem with no key in the text.
 */
export async function checkAiKey(company: AiCompany, key: string, fetchImpl: typeof fetch = fetch, timeoutMs = 15_000): Promise<KeyCheck> {
  const info = companyInfo(company);
  const { url, headers } = info.check(key.trim());
  let response: Response;
  try {
    response = await fetchImpl(url, { method: 'GET', headers, signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    return { ok: false, reason: 'unreachable', message: `Couldn't reach ${info.name}. Check your connection and try again.` };
  }
  if (response.ok) return { ok: true, models: await modelIds(response) };
  // Google answers a bad key with 400 API_KEY_INVALID rather than 401.
  if (response.status === 401 || response.status === 403 || (company === 'gemini' && response.status === 400)) {
    return { ok: false, reason: 'rejected', message: `${info.name} didn't accept that key.` };
  }
  return { ok: false, reason: 'error', message: `${info.name} answered with an error (${response.status}). Try again in a minute.` };
}

/** Model ids from an OpenAI-style `{data: [{id}]}` list or Google's `{models: [{name: "models/..."}]}`. */
async function modelIds(response: Response): Promise<string[]> {
  try {
    const body = (await response.json()) as { data?: unknown; models?: unknown };
    const rows = Array.isArray(body.data) ? body.data : Array.isArray(body.models) ? body.models : [];
    return rows
      .map((r) => (r && typeof r === 'object' ? ((r as { id?: unknown; name?: unknown }).id ?? (r as { name?: unknown }).name) : null))
      .filter((id): id is string => typeof id === 'string')
      .map((id) => id.replace(/^models\//, ''));
  } catch {
    return [];
  }
}

/**
 * The model the Assistant runs on with this company's key, chosen from the ids its check listed (null: no list, so the
 * company's first priced model); null when the list holds no priced model.
 */
export function pickModel(company: AiCompany, ids: readonly string[] | null): string | null {
  if (company === 'anthropic') return ANTHROPIC_MODEL;
  if (isLocalAiServer(company)) return null;
  return pickPricedModel(company, company === 'openrouter' ? null : ids);
}
