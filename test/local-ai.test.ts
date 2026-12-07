/**
 * act/local-ai.ts, main/ipc/local-ai-handlers.ts and the local branch of act/company-turn.ts: finding Ollama
 * and LM Studio on loopback, picking a model that can drive the Assistant, and a turn that goes to 127.0.0.1 and
 * nowhere else. Fetch is faked, so no server needs to run.
 */

import './hostFixture.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AI_COMPANIES, detectCompany } from '../act/ai-keys.js';
import { actionFromText, findLocalAi, LOCAL_AI_KEY, pickLocalModel, probeLocalAi } from '../act/local-ai.js';
import { companyTurn } from '../act/company-turn.js';
import { buildMessagesBody } from '../act/prompt.js';
import { openAiKeyring } from '../main/electron/ai-keyring.js';
import { registerLocalAiHandlers, type UseLocalAiResult } from '../main/ipc/local-ai-handlers.js';
import type { HostIpc } from '../host-types.js';
import type { SecureStorage } from '../host-types.js';

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

/** A computer where Ollama runs with the given models and capabilities, and LM Studio does not. */
function ollamaOnly(models: Record<string, string[]>) {
  const urls: string[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    urls.push(u);
    if (u === 'http://127.0.0.1:11434/v1/models') return json({ data: Object.keys(models).map((id) => ({ id })) });
    if (u === 'http://127.0.0.1:11434/api/show') {
      const { model } = JSON.parse(String(init?.body)) as { model: string };
      return json({ capabilities: models[model] ?? [] });
    }
    throw new TypeError('fetch failed');
  }) as typeof fetch;
  return { fetchImpl, urls };
}

test('a running Ollama is found with each model’s capabilities, and a server that is not running is left out', async () => {
  const { fetchImpl, urls } = ollamaOnly({ 'qwen3:4b': ['completion', 'tools'], 'nomic-embed-text:latest': ['embedding'] });
  const found = await findLocalAi(fetchImpl);
  assert.equal(found.length, 1);
  assert.equal(found[0]!.server, 'ollama');
  assert.deepEqual(found[0]!.models.find((m) => m.id === 'qwen3:4b'), { id: 'qwen3:4b', tools: true, vision: false });
  assert.equal(found[0]!.picked, 'qwen3:4b');
  assert.ok(urls.every((u) => u.startsWith('http://127.0.0.1:')), `only loopback was asked: ${urls.join(', ')}`);
  assert.ok(urls.includes('http://127.0.0.1:1234/v1/models'), 'LM Studio was looked for too');
});

test('an Ollama cloud model is never offered or picked, because its pages would leave this computer', async () => {
  const show: Record<string, Record<string, unknown>> = {
    'llama3.2:3b': { capabilities: ['completion', 'tools'] },
    'gpt-oss:120b-cloud': { capabilities: ['completion', 'tools'], remote_host: 'https://ollama.com:443', remote_model: 'gpt-oss:120b' },
    'qwen3-coder:480b': { capabilities: ['completion', 'tools'], remote_host: 'https://ollama.com:443' },
    'deepseek-v3.1:671b-cloud': { capabilities: ['completion', 'tools'] },
  };
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    if (u === 'http://127.0.0.1:11434/v1/models') return json({ data: Object.keys(show).map((id) => ({ id })) });
    if (u === 'http://127.0.0.1:11434/api/show') return json(show[(JSON.parse(String(init?.body)) as { model: string }).model]);
    throw new TypeError('fetch failed');
  }) as typeof fetch;
  const found = await probeLocalAi('ollama', fetchImpl);
  assert.deepEqual(found?.models.map((m) => m.id), ['llama3.2:3b']);
  assert.equal(found?.picked, 'llama3.2:3b');
});

test('nothing running means nothing found, not an error', async () => {
  const fetchImpl = (async () => {
    throw new TypeError('fetch failed');
  }) as typeof fetch;
  assert.deepEqual(await findLocalAi(fetchImpl), []);
});

test('LM Studio is read from its own model list when it has one', async () => {
  const fetchImpl = (async (url: string | URL | Request) => {
    const u = String(url);
    if (u === 'http://127.0.0.1:1234/v1/models') return json({ data: [{ id: 'text-embedding-nomic' }, { id: 'google/gemma-3-4b' }] });
    if (u === 'http://127.0.0.1:1234/api/v0/models') {
      return json({ data: [{ id: 'google/gemma-3-4b', type: 'vlm', capabilities: ['tool_use'] }, { id: 'text-embedding-nomic', type: 'embeddings' }] });
    }
    throw new TypeError('fetch failed');
  }) as typeof fetch;
  const found = await probeLocalAi('lmstudio', fetchImpl);
  assert.equal(found?.picked, 'google/gemma-3-4b');
  assert.deepEqual(found?.models[1], { id: 'google/gemma-3-4b', vision: true, tools: true });
});

test('the picked model can call tools, is never an embedding model, and prefers a family that follows tool schemas', () => {
  assert.equal(pickLocalModel([{ id: 'phi3:mini' }, { id: 'llama3.2:3b' }]), 'llama3.2:3b');
  assert.equal(pickLocalModel([{ id: 'qwen3:4b', tools: false }, { id: 'mistral:7b', tools: true }]), 'mistral:7b');
  assert.equal(pickLocalModel([{ id: 'phi3:mini' }]), 'phi3:mini', 'an unknown family still runs when the server does not say it cannot');
  assert.equal(pickLocalModel([{ id: 'nomic-embed-text' }, { id: 'bge-m3' }]), null);
  assert.equal(pickLocalModel([]), null);
});

test('local servers are in the company list but never guessed from a pasted key', () => {
  const locals = AI_COMPANIES.filter((c) => c.local).map((c) => c.id);
  assert.deepEqual(locals, ['ollama', 'lmstudio']);
  for (const key of ['local', 'sk-example', 'ollama']) assert.ok(!detectCompany(key).some((c) => locals.includes(c)));
});

test('a local turn goes to the loopback server with the one action tool, and its tool call reads back as the action', async () => {
  const seen: Array<{ url: string; body: Record<string, unknown> }> = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    seen.push({ url: String(url), body: JSON.parse(String(init?.body)) });
    return json({
      id: 'x',
      object: 'chat.completion',
      created: 0,
      model: 'qwen3:4b',
      choices: [
        {
          index: 0,
          finish_reason: 'tool_calls',
          message: {
            role: 'assistant',
            content: '',
            tool_calls: [{ id: 'c1', type: 'function', function: { name: 'propose_action', arguments: '{"kind":"click","ref":"r1"}' } }],
          },
        },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    });
  }) as typeof fetch;
  const body = buildMessagesBody('qwen3:4b', {
    goal: 'click submit',
    digest: { url: 'https://example.com', title: 'x', excerpt: 'x', elements: [{ ref: 'r1', role: 'button', name: 'Submit', visible: true, enabled: true }] },
    history: [],
    canLook: false,
  });
  const result = await companyTurn('ollama', LOCAL_AI_KEY, 'qwen3:4b', body, { fetchImpl });
  assert.equal(seen.length, 1);
  assert.equal(seen[0]!.url, 'http://127.0.0.1:11434/v1/chat/completions');
  assert.equal(seen[0]!.body.model, 'qwen3:4b');
  assert.equal((seen[0]!.body.tools as Array<{ function: { name: string } }>)[0]!.function.name, 'propose_action');
  assert.deepEqual(result.body.content, [{ type: 'tool_use', name: 'propose_action', input: { kind: 'click', ref: 'r1' } }]);
});

const fakeSecure: SecureStorage = {
  available: () => true,
  encrypt: (text) => Buffer.from(`sealed:${text}`),
  decrypt: (data) => data.toString().slice('sealed:'.length),
};

function handlers(fetchImpl: typeof fetch) {
  const dir = mkdtempSync(join(tmpdir(), 'local-ai-'));
  const ring = openAiKeyring(join(dir, 'ai-keys.enc'), join(dir, 'legacy.enc'), fakeSecure);
  ring.save('openai', 'sk-proj-example', 'gpt-5-mini');
  const routes = new Map<string, (...args: unknown[]) => unknown>();
  const ipc = { handle: (ch: string, fn: (...args: unknown[]) => unknown) => routes.set(ch, fn), on: () => {} } as unknown as HostIpc;
  let applied = 0;
  registerLocalAiHandlers(ipc, { keyring: () => ring, apply: () => applied++, fetchImpl });
  const use = (server: unknown, model?: unknown) => routes.get('local-ai:use')!({}, server, model) as Promise<UseLocalAiResult>;
  return { ring, use, applied: () => applied };
}

test('using a running local server saves it with no key and makes it the active one', async () => {
  const h = handlers(ollamaOnly({ 'qwen3:4b': ['completion', 'tools'] }).fetchImpl);
  const result = await h.use('ollama');
  assert.deepEqual(result, { used: true, server: 'ollama', model: 'qwen3:4b' });
  assert.deepEqual(h.ring.active(), { company: 'ollama', key: LOCAL_AI_KEY, model: 'qwen3:4b' });
  assert.equal(h.applied(), 1);
  assert.ok(h.ring.list().some((k) => k.company === 'openai'), 'the other saved key is kept');
});

test('asking to use an Ollama cloud model by name saves the local pick instead', async () => {
  const h = handlers(ollamaOnly({ 'qwen3:4b': ['completion', 'tools'], 'gpt-oss:120b-cloud': ['completion', 'tools'] }).fetchImpl);
  assert.deepEqual(await h.use('ollama', 'gpt-oss:120b-cloud'), { used: true, server: 'ollama', model: 'qwen3:4b' });
});

test('a server that is not answering, or has no usable model, is never saved', async () => {
  const none = handlers((async () => {
    throw new TypeError('fetch failed');
  }) as typeof fetch);
  const down = await none.use('ollama');
  assert.equal(down.used, false);
  assert.equal(none.ring.active()?.company, 'openai');

  const embedOnly = handlers(ollamaOnly({ 'nomic-embed-text': ['embedding'] }).fetchImpl);
  const noModel = await embedOnly.use('ollama');
  assert.equal(noModel.used, false);
  assert.match((noModel as { message: string }).message, /no model/);
  assert.equal(embedOnly.applied(), 0);

  const bogus = handlers(ollamaOnly({ 'qwen3:4b': ['tools'] }).fetchImpl);
  assert.equal((await bogus.use('not-a-server')).used, false);
  assert.equal((await bogus.use('ollama', 'not-installed:1b')).used, true, 'an unknown model falls back to the picked one');
  assert.equal(bogus.ring.active()?.model, 'qwen3:4b');
});

test('an action a small model wrote as text is read back, and anything else is not', () => {
  assert.deepEqual(actionFromText('done'), { type: 'done' });
  assert.deepEqual(actionFromText('```json\n{"type":"click","ref":"r1"}\n```'), { type: 'click', ref: 'r1' });
  assert.deepEqual(actionFromText('{"name":"click","parameters":{"ref":"r1"}}'), { type: 'click', ref: 'r1' });
  assert.deepEqual(actionFromText('{"name":"propose_action","arguments":{"type":"stuck"}}'), { type: 'stuck' });
  for (const text of ['', 'I will click the Submit button.', '[1,2]', '{"name":"click"}', '{"ref":"r1"}', 'Click it']) {
    assert.equal(actionFromText(text), null, text);
  }
});

const textReply = (text: string) =>
  (async () =>
    json({
      id: 'x',
      object: 'chat.completion',
      created: 0,
      model: 'm',
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: text } }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    })) as unknown as typeof fetch;

const someBody = () =>
  buildMessagesBody('m', {
    goal: 'click submit',
    digest: { url: 'https://example.com', title: 'x', excerpt: 'x', elements: [{ ref: 'r1', role: 'button', name: 'Submit', visible: true, enabled: true }] },
    history: [],
    canLook: false,
  });

test('a local model that writes its action as text gets that action, and a company model does not', async () => {
  const text = '{"name":"click","parameters":{"ref":"r1"}}';
  const local = await companyTurn('ollama', LOCAL_AI_KEY, 'm', someBody(), { fetchImpl: textReply(text) });
  assert.deepEqual(local.body.content, [{ type: 'tool_use', name: 'propose_action', input: { type: 'click', ref: 'r1' } }]);
  await assert.rejects(companyTurn('deepseek', 'sk-example', 'm', someBody(), { fetchImpl: textReply(text) }), /required tool/);
});
