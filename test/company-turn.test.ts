/**
 * addons/assistant/act/company-turn.ts and the other-company branch of proposeAction: the request each company's SDK provider
 * sends, and its reply read back through the same parser as Claude's. Fetch is faked; no key leaves the test.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { proposeAction, setByokApiKey, setCompanyKey, currentActModel, canChooseActModel, ClaudeActionError } from '../act/claude.js';
import { companyTurn, toSdkPrompt } from '../act/company-turn.js';
import { buildMessagesBody } from '../act/prompt.js';
import type { ActionDigest } from '../act/types.js';

const DIGEST: ActionDigest = {
  url: 'https://example.com/form',
  title: 'Example form',
  excerpt: 'A short example page with one button.',
  elements: [{ ref: 'r1', role: 'button', name: 'Submit', visible: true, enabled: true }],
};

const turnBody = (withImage: boolean) =>
  buildMessagesBody('m', {
    goal: 'click submit',
    digest: DIGEST,
    history: [],
    canLook: false,
    ...(withImage ? { screenshot: { base64: 'iVBORw0KGgo=', labels: [] } } : {}),
  });

interface Seen {
  url: string;
  headers: Headers;
  body: Record<string, unknown>;
}

function recorder(reply: (seen: Seen) => Response) {
  const seen: Seen[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const s = { url: String(url), headers: new Headers(init?.headers), body: JSON.parse(String(init?.body ?? '{}')) };
    seen.push(s);
    return reply(s);
  }) as typeof fetch;
  return { seen, fetchImpl };
}

const chatReply = (args: unknown) =>
  new Response(
    JSON.stringify({
      id: 'c1',
      object: 'chat.completion',
      created: 1,
      model: 'deepseek-flash',
      choices: [
        {
          index: 0,
          finish_reason: 'tool_calls',
          message: { role: 'assistant', content: null, tool_calls: [{ id: 't1', type: 'function', function: { name: 'propose_action', arguments: JSON.stringify(args) } }] },
        },
      ],
      usage: { prompt_tokens: 1200, completion_tokens: 30, total_tokens: 1230 },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );

test('the prompt keeps the system text, page blocks and tool, and drops pictures for a model that cannot read them', () => {
  const body = turnBody(true);
  const withPics = toSdkPrompt(body, true);
  assert.match(withPics.system, /You control a web browser/);
  assert.equal(withPics.tool.name, 'propose_action');
  const parts = withPics.messages[0]!.content as Array<{ type: string }>;
  assert.equal(parts.filter((p) => p.type === 'image').length, 1);
  const noPics = toSdkPrompt(body, false).messages[0]!.content as Array<{ type: string }>;
  assert.equal(noPics.filter((p) => p.type === 'image').length, 0);
  assert.ok(noPics.some((p) => p.type === 'text'));
});

test('a DeepSeek turn forces the action tool on its own host, and the reply parses like a Claude one', async () => {
  const r = recorder(() => chatReply({ type: 'click', ref: 'r1' }));
  const result = await companyTurn('deepseek', 'test-key', 'deepseek-flash', turnBody(false), { fetchImpl: r.fetchImpl });
  assert.equal(r.seen.length, 1);
  assert.equal(r.seen[0]!.url, 'https://api.deepseek.com/chat/completions');
  assert.equal(r.seen[0]!.headers.get('authorization'), 'Bearer test-key');
  assert.deepEqual(r.seen[0]!.body.tool_choice, { type: 'function', function: { name: 'propose_action' } });
  assert.deepEqual(result.body.content, [{ type: 'tool_use', name: 'propose_action', input: { type: 'click', ref: 'r1' } }]);
  assert.equal(result.inputTokens, 1200);
});

test('OpenAI and Gemini turns go to their own fixed hosts with the key and the tool', async () => {
  const cases = [
    { company: 'openai' as const, host: 'https://api.openai.com/', auth: (h: Headers) => h.get('authorization') === 'Bearer test-key' },
    { company: 'gemini' as const, host: 'https://generativelanguage.googleapis.com/', auth: (h: Headers) => h.get('x-goog-api-key') === 'test-key' },
    { company: 'groq' as const, host: 'https://api.groq.com/', auth: (h: Headers) => h.get('authorization') === 'Bearer test-key' },
    { company: 'xai' as const, host: 'https://api.x.ai/', auth: (h: Headers) => h.get('authorization') === 'Bearer test-key' },
    { company: 'moonshot' as const, host: 'https://api.moonshot.ai/', auth: (h: Headers) => h.get('authorization') === 'Bearer test-key' },
    { company: 'openrouter' as const, host: 'https://openrouter.ai/', auth: (h: Headers) => h.get('authorization') === 'Bearer test-key' },
  ];
  for (const c of cases) {
    const r = recorder(() => new Response('{"error":{"message":"nope"}}', { status: 500, headers: { 'content-type': 'application/json' } }));
    await assert.rejects(
      () => companyTurn(c.company, 'test-key', 'some-model', turnBody(false), { fetchImpl: r.fetchImpl }),
      (err: Error & { status?: number }) => err.status === 500 && !err.message.includes('test-key'),
      c.company,
    );
    assert.equal(r.seen.length, 1, `${c.company} made one request, no retries`);
    assert.ok(r.seen[0]!.url.startsWith(c.host), `${c.company}: ${r.seen[0]!.url}`);
    assert.ok(c.auth(r.seen[0]!.headers), `${c.company} sends the key`);
    assert.match(JSON.stringify(r.seen[0]!.body), /propose_action/, `${c.company} offers the tool`);
  }
});

test('with another company active, proposeAction runs there on its model and the Claude choices step aside', async () => {
  const original = globalThis.fetch;
  const r = recorder(() => chatReply({ type: 'done', value: 'ok' }));
  globalThis.fetch = r.fetchImpl;
  setByokApiKey(null);
  setCompanyKey({ company: 'deepseek', key: 'test-key', model: 'deepseek-flash' });
  try {
    assert.equal(currentActModel(), 'deepseek-flash');
    assert.equal(canChooseActModel(), false);
    const action = await proposeAction('finish', DIGEST, [], { canLook: true, screenshot: { base64: 'iVBORw0KGgo=', labels: [] } });
    assert.deepEqual(action, { type: 'done', value: 'ok' });
    assert.equal(r.seen[0]!.url, 'https://api.deepseek.com/chat/completions');
    assert.doesNotMatch(JSON.stringify(r.seen[0]!.body), /iVBORw0KGgo/, 'DeepSeek reads no pictures, so none is sent');
    assert.doesNotMatch(JSON.stringify(r.seen[0]!.body), /"look"/, 'nor offered the look action');
  } finally {
    setCompanyKey(null);
    globalThis.fetch = original;
  }
});

test('a reply with no tool call is a turn failure that names the company', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = recorder(
    () =>
      new Response(
        JSON.stringify({
          id: 'c1',
          object: 'chat.completion',
          created: 1,
          model: 'deepseek-flash',
          choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'I would click it.' } }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
  ).fetchImpl;
  setCompanyKey({ company: 'deepseek', key: 'test-key', model: 'deepseek-flash' });
  try {
    await assert.rejects(() => proposeAction('finish', DIGEST, []), (err: unknown) => err instanceof ClaudeActionError && /^DeepSeek .*propose_action/.test(err.message));
  } finally {
    setCompanyKey(null);
    globalThis.fetch = original;
  }
});

test('a model with no known price is refused before any request leaves', async () => {
  const original = globalThis.fetch;
  const r = recorder(() => chatReply({ type: 'done', value: 'ok' }));
  globalThis.fetch = r.fetchImpl;
  setCompanyKey({ company: 'openai', key: 'test-key', model: 'gpt-9-unpriced' });
  try {
    await assert.rejects(() => proposeAction('finish', DIGEST, []), /doesn't know what gpt-9-unpriced costs/);
    assert.equal(r.seen.length, 0);
  } finally {
    setCompanyKey(null);
    globalThis.fetch = original;
  }
});

test('a model on this computer runs with no price row, on loopback, and is sent no picture', async () => {
  const original = globalThis.fetch;
  const r = recorder(() => chatReply({ type: 'done', value: 'ok' }));
  globalThis.fetch = r.fetchImpl;
  setCompanyKey({ company: 'ollama', key: '', model: 'qwen3:4b' });
  try {
    const action = await proposeAction('finish', DIGEST, [], { canLook: true, screenshot: { base64: 'iVBORw0KGgo=', labels: [] } });
    assert.deepEqual(action, { type: 'done', value: 'ok' });
    assert.equal(r.seen[0]!.url, 'http://127.0.0.1:11434/v1/chat/completions');
    assert.doesNotMatch(JSON.stringify(r.seen[0]!.body), /iVBORw0KGgo/);
  } finally {
    setCompanyKey(null);
    globalThis.fetch = original;
  }
});
