/**
 * AI servers already running on this computer that the Assistant can use with no key: Ollama and LM Studio, which
 * both answer the OpenAI API on a fixed loopback port. Finding them is a few requests to 127.0.0.1 and nothing else,
 * so it never reaches the network.
 */

/** The local servers the Browser looks for. */
export type LocalAiServer = 'ollama' | 'lmstudio';

export interface LocalAiServerInfo {
  id: LocalAiServer;
  name: string;
  /** The OpenAI-compatible base URL, always loopback. */
  baseUrl: string;
}

// 127.0.0.1 rather than localhost: both servers bind IPv4 loopback by default, and localhost can resolve to ::1 first.
export const LOCAL_AI_SERVERS: readonly LocalAiServerInfo[] = [
  { id: 'ollama', name: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1' },
  { id: 'lmstudio', name: 'LM Studio', baseUrl: 'http://127.0.0.1:1234/v1' },
];

/**
 * What the keyring stores in place of a key for a local server. Not a secret: the servers ignore it, and the AI SDK
 * provider only needs some value to send.
 */
export const LOCAL_AI_KEY = 'local';

export function isLocalAiServer(value: unknown): value is LocalAiServer {
  return typeof value === 'string' && LOCAL_AI_SERVERS.some((s) => s.id === value);
}

export function localServerInfo(id: LocalAiServer): LocalAiServerInfo {
  const info = LOCAL_AI_SERVERS.find((s) => s.id === id);
  if (!info) throw new Error(`Unknown local AI server: ${id}`);
  return info;
}

export interface LocalModel {
  id: string;
  /** Whether the server says the model can call tools; `undefined` when the server does not say. */
  tools?: boolean;
  /** Whether the server says the model reads images; `undefined` when the server does not say. */
  vision?: boolean;
  /** True when the server runs the model elsewhere (an Ollama cloud model), so pages would leave this computer. */
  remote?: boolean;
}

export interface FoundLocalAi {
  server: LocalAiServer;
  name: string;
  models: LocalModel[];
  /** The model the Assistant would use, or null when none of the models can drive it. */
  picked: string | null;
  // `models` holds only models that run on this computer; a cloud model the server also lists is left out.
}

// Ollama names its cloud models with this suffix, so a server that does not report remote_host is still caught.
const CLOUD_NAME = /[:-]cloud$/i;

// Models that only embed text or transcribe speech cannot answer a turn at all.
const NOT_A_CHAT_MODEL = /embed|bge-|e5-|minilm|rerank|whisper|tts|clip/i;

// Families that call tools reliably at a small size, best first. Measured per family before a row is added here.
const PREFERRED: readonly RegExp[] = [/qwen3/i, /gpt-oss/i, /llama3\.[1-9]|llama-3\.[1-9]/i, /gemma3|gemma-3/i, /mistral|ministral/i];

/** The model the Assistant runs on: a chat model that can call tools, from a preferred family when there is one. */
export function pickLocalModel(models: readonly LocalModel[]): string | null {
  const usable = models.filter((m) => !NOT_A_CHAT_MODEL.test(m.id) && m.tools !== false);
  for (const family of PREFERRED) {
    const hit = usable.find((m) => family.test(m.id));
    if (hit) return hit.id;
  }
  return usable[0]?.id ?? null;
}

type FetchLike = typeof fetch;

async function getJson(fetchImpl: FetchLike, url: string, timeoutMs: number, init?: RequestInit): Promise<unknown> {
  const response = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response.json();
}

function ids(body: unknown): string[] {
  const data = body && typeof body === 'object' ? (body as { data?: unknown }).data : undefined;
  if (!Array.isArray(data)) return [];
  return data.map((r) => (r && typeof r === 'object' ? (r as { id?: unknown }).id : null)).filter((id): id is string => typeof id === 'string');
}

/** Ollama's own API says per model whether it calls tools and reads images; its OpenAI list does not. */
async function ollamaCapabilities(fetchImpl: FetchLike, id: string, timeoutMs: number): Promise<Pick<LocalModel, 'tools' | 'vision' | 'remote'>> {
  try {
    const body = (await getJson(fetchImpl, 'http://127.0.0.1:11434/api/show', timeoutMs, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: id }),
    })) as { capabilities?: unknown; remote_host?: unknown; remote_model?: unknown };
    const remote = Boolean(body.remote_host || body.remote_model) ? { remote: true } : {};
    if (!Array.isArray(body.capabilities)) return remote;
    return { tools: body.capabilities.includes('tools'), vision: body.capabilities.includes('vision'), ...remote };
  } catch {
    return {};
  }
}

/** LM Studio's own API names each model's type and whether it was trained for tool use. */
async function lmStudioCapabilities(fetchImpl: FetchLike, timeoutMs: number): Promise<Map<string, Pick<LocalModel, 'tools' | 'vision'>>> {
  const out = new Map<string, Pick<LocalModel, 'tools' | 'vision'>>();
  try {
    const body = (await getJson(fetchImpl, 'http://127.0.0.1:1234/api/v0/models', timeoutMs)) as { data?: unknown };
    for (const row of Array.isArray(body.data) ? body.data : []) {
      const r = row as { id?: unknown; type?: unknown; capabilities?: unknown };
      if (typeof r.id !== 'string') continue;
      out.set(r.id, {
        vision: r.type === 'vlm',
        ...(Array.isArray(r.capabilities) ? { tools: r.capabilities.includes('tool_use') } : {}),
      });
    }
  } catch {
    // Older LM Studio builds have no /api/v0; the OpenAI list alone still works.
  }
  return out;
}

/** One server's models, or null when nothing answers on its port. */
export async function probeLocalAi(server: LocalAiServer, fetchImpl: FetchLike = fetch, timeoutMs = 1_500): Promise<FoundLocalAi | null> {
  const info = localServerInfo(server);
  let list: string[];
  try {
    list = ids(await getJson(fetchImpl, `${info.baseUrl}/models`, timeoutMs));
  } catch {
    return null;
  }
  let models: LocalModel[];
  if (server === 'ollama') {
    models = await Promise.all(list.map(async (id) => ({ id, ...(await ollamaCapabilities(fetchImpl, id, timeoutMs)) })));
  } else {
    const caps = await lmStudioCapabilities(fetchImpl, timeoutMs);
    models = list.map((id) => ({ id, ...caps.get(id) }));
  }
  // A signed-in Ollama serves its cloud models on the same loopback address, and the row promises pages stay here.
  models = models.filter((m) => !m.remote && !CLOUD_NAME.test(m.id));
  return { server, name: info.name, models, picked: pickLocalModel(models) };
}

/** Every local AI server that answers, in the order LOCAL_AI_SERVERS lists them. */
export async function findLocalAi(fetchImpl: FetchLike = fetch, timeoutMs = 1_500): Promise<FoundLocalAi[]> {
  const found = await Promise.all(LOCAL_AI_SERVERS.map((s) => probeLocalAi(s.id, fetchImpl, timeoutMs)));
  return found.filter((f): f is FoundLocalAi => f !== null);
}

/**
 * The action a small local model wrote as text instead of calling the tool: a bare word such as `done`, the action
 * object itself, or a `{name, parameters}` call printed as JSON. Null for anything else. The result still goes
 * through the app's own parser and checks, so a wrong action read here is refused, never run.
 */
export function actionFromText(text: string): Record<string, unknown> | null {
  const t = text.trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
  if (/^[a-z]+$/.test(t)) return { type: t };
  let obj: unknown;
  try {
    obj = JSON.parse(t);
  } catch {
    return null;
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const o = obj as Record<string, unknown>;
  if (typeof o.type === 'string') return o;
  const params = o.parameters ?? o.arguments;
  if (typeof o.name !== 'string' || !params || typeof params !== 'object' || Array.isArray(params)) return null;
  // Some models name the call after the action and put a stray value in `type`, so the name wins unless it is the tool's.
  return o.name === 'propose_action' ? (params as Record<string, unknown>) : { ...(params as Record<string, unknown>), type: o.name };
}
