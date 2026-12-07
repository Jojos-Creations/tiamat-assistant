/**
 * addons/assistant/act/claude.ts's parsing and error handling, against a mocked fetch —
 * no network call, no real API key. What a live key buys on top of this is
 * covered by plans/queue.yaml's MANUAL evidence_required bullet, not here.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { proposeAction, ClaudeActionError, setByokApiKey } from '../act/claude.js';
import type { ActionDigest } from '../act/types.js';

const DIGEST: ActionDigest = {
  url: 'https://example.com/form',
  title: 'Example form',
  excerpt: 'A short example page with one button.',
  elements: [{ ref: 'r1', role: 'button', name: 'Submit', visible: true, enabled: true }],
};

function fakeResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    json: async () => body,
  } as Response;
}

/** Runs fn with ANTHROPIC_API_KEY set to `value` (or deleted, if undefined), restoring the original afterward. */
async function withApiKey<T>(value: string | undefined, fn: () => Promise<T>): Promise<T> {
  const original = process.env.ANTHROPIC_API_KEY;
  if (value === undefined) delete process.env.ANTHROPIC_API_KEY;
  else process.env.ANTHROPIC_API_KEY = value;
  try {
    return await fn();
  } finally {
    if (original === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = original;
  }
}

/** Runs fn with the module's BYOK override set to `value`, always clearing it back to null afterward (token-byok) -- never leaks into a later test regardless of how fn exits. */
async function withByokApiKey<T>(value: string | null, fn: () => Promise<T>): Promise<T> {
  setByokApiKey(value);
  try {
    return await fn();
  } finally {
    setByokApiKey(null);
  }
}

test('throws ClaudeActionError when ANTHROPIC_API_KEY is not set', async () => {
  await withApiKey(undefined, async () => {
    await assert.rejects(() => proposeAction('goal', DIGEST, []), (err: unknown) => {
      assert.ok(err instanceof ClaudeActionError);
      assert.match((err as Error).message, /ANTHROPIC_API_KEY/);
      return true;
    });
  });
});

test('parses a propose_action tool_use response into an AgentAction', async (t) => {
  t.mock.method(globalThis, 'fetch', async () =>
    fakeResponse(200, {
      content: [{ type: 'tool_use', input: { type: 'click', ref: 'r1' } }],
      usage: { input_tokens: 100, output_tokens: 12 },
    }),
  );

  await withApiKey('sk-ant-test-dummy', async () => {
    const action = await proposeAction('click the submit button', DIGEST, []);
    assert.deepEqual(action, { type: 'click', ref: 'r1' });
  });
});

test('carries value through for fill/select/navigate/scroll actions', async (t) => {
  t.mock.method(globalThis, 'fetch', async () =>
    fakeResponse(200, { content: [{ type: 'tool_use', input: { type: 'navigate', value: 'https://example.com/next' } }] }),
  );

  await withApiKey('sk-ant-test-dummy', async () => {
    const action = await proposeAction('go to the next page', DIGEST, []);
    assert.deepEqual(action, { type: 'navigate', value: 'https://example.com/next' });
  });
});

test('throws ClaudeActionError when the API responds with an error', async (t) => {
  t.mock.method(globalThis, 'fetch', async () =>
    fakeResponse(401, { type: 'error', error: { message: 'invalid x-api-key' } }),
  );

  await withApiKey('sk-ant-test-dummy', async () => {
    await assert.rejects(() => proposeAction('goal', DIGEST, []), (err: unknown) => {
      assert.ok(err instanceof ClaudeActionError);
      assert.match((err as Error).message, /invalid x-api-key/);
      return true;
    });
  });
});

test('throws ClaudeActionError when the response has no tool_use block', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => fakeResponse(200, { content: [{ type: 'text', text: 'thinking out loud' }] }));

  await withApiKey('sk-ant-test-dummy', async () => {
    await assert.rejects(() => proposeAction('goal', DIGEST, []), ClaudeActionError);
  });
});

test('throws ClaudeActionError when the tool call proposes an action type outside the closed union', async (t) => {
  t.mock.method(globalThis, 'fetch', async () =>
    fakeResponse(200, { content: [{ type: 'tool_use', input: { type: 'delete', ref: 'r1' } }] }),
  );

  await withApiKey('sk-ant-test-dummy', async () => {
    await assert.rejects(() => proposeAction('goal', DIGEST, []), (err: unknown) => {
      assert.ok(err instanceof ClaudeActionError);
      assert.match((err as Error).message, /invalid action type/);
      return true;
    });
  });
});

test('never sends the raw API key anywhere but the x-api-key header', async (t) => {
  const calls: Array<[string | URL | Request, RequestInit | undefined]> = [];
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    calls.push([input, init]);
    return fakeResponse(200, { content: [{ type: 'tool_use', input: { type: 'stuck' } }] });
  });

  await withApiKey('sk-ant-test-dummy-secret', async () => {
    await proposeAction('goal', DIGEST, []);
  });

  assert.equal(calls.length, 1);
  const call = calls[0];
  assert.ok(call);
  const [, init] = call;
  const headers = init?.headers as Record<string, string>;
  assert.equal(headers['x-api-key'], 'sk-ant-test-dummy-secret');
  assert.doesNotMatch(String(init?.body ?? ''), /sk-ant-test-dummy-secret/);
});

// token-byok: electron/main.ts's setByokApiKey override, the one hook point
// a BYOK settings save/clear has into this module.

test('a BYOK override is used instead of process.env.ANTHROPIC_API_KEY, even when the env var is set to something else', async (t) => {
  const calls: Array<[string | URL | Request, RequestInit | undefined]> = [];
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    calls.push([input, init]);
    return fakeResponse(200, { content: [{ type: 'tool_use', input: { type: 'stuck' } }] });
  });

  // Deliberately an invalid-looking env key -- proves BYOK wins, not just
  // that BYOK works when the env var happens to be unset.
  await withApiKey('sk-ant-INVALID-env-key', async () => {
    await withByokApiKey('sk-ant-real-byok-key', async () => {
      await proposeAction('goal', DIGEST, []);
    });
  });

  assert.equal(calls.length, 1);
  const [, init] = calls[0]!;
  const headers = init?.headers as Record<string, string>;
  assert.equal(headers['x-api-key'], 'sk-ant-real-byok-key');
});

test('with no BYOK key ever set, process.env.ANTHROPIC_API_KEY still works completely unchanged (BYOK is additive, not breaking)', async (t) => {
  const calls: Array<[string | URL | Request, RequestInit | undefined]> = [];
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    calls.push([input, init]);
    return fakeResponse(200, { content: [{ type: 'tool_use', input: { type: 'stuck' } }] });
  });

  await withApiKey('sk-ant-only-the-env-key', async () => {
    const action = await proposeAction('goal', DIGEST, []);
    assert.deepEqual(action, { type: 'stuck' });
  });

  const [, init] = calls[0]!;
  const headers = init?.headers as Record<string, string>;
  assert.equal(headers['x-api-key'], 'sk-ant-only-the-env-key');
});

test('clearing a BYOK override (setByokApiKey(null)) falls back to process.env.ANTHROPIC_API_KEY again', async (t) => {
  const calls: Array<[string | URL | Request, RequestInit | undefined]> = [];
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    calls.push([input, init]);
    return fakeResponse(200, { content: [{ type: 'tool_use', input: { type: 'stuck' } }] });
  });

  await withApiKey('sk-ant-fallback-after-clear', async () => {
    setByokApiKey('sk-ant-temporary-byok');
    setByokApiKey(null); // simulates the settings UI's Clear action
    await proposeAction('goal', DIGEST, []);
  });

  const [, init] = calls[0]!;
  const headers = init?.headers as Record<string, string>;
  assert.equal(headers['x-api-key'], 'sk-ant-fallback-after-clear');
});

test('asks Haiku by default with an unforced, strict tool call, low effort and the refusal fallback', async (t) => {
  const original = process.env.ANTHROPIC_MODEL;
  delete process.env.ANTHROPIC_MODEL;
  t.after(() => {
    if (original !== undefined) process.env.ANTHROPIC_MODEL = original;
  });
  const calls: (RequestInit | undefined)[] = [];
  t.mock.method(globalThis, 'fetch', async (_input: unknown, init?: RequestInit) => {
    calls.push(init);
    return fakeResponse(200, { content: [{ type: 'thinking', thinking: '' }, { type: 'tool_use', input: { type: 'stuck' } }] });
  });

  await withApiKey('sk-ant-test-dummy', async () => {
    assert.deepEqual(await proposeAction('goal', DIGEST, []), { type: 'stuck' });
  });

  const body = JSON.parse(String(calls[0]?.body));
  assert.equal(body.model, 'claude-haiku-5-5');
  assert.deepEqual(body.tool_choice, { type: 'auto', disable_parallel_tool_use: true }, 'current models reject a forced tool_choice');
  assert.equal(body.tools[0].strict, true);
  assert.deepEqual(body.output_config, { effort: 'low' });
  assert.equal(body.fallbacks, 'default');
  assert.equal((calls[0]?.headers as Record<string, string>)['anthropic-beta'], 'server-side-fallback-2026-07-01');
});

test('an older ANTHROPIC_MODEL gets neither effort nor the fallback beta', async (t) => {
  const original = process.env.ANTHROPIC_MODEL;
  process.env.ANTHROPIC_MODEL = 'claude-sonnet-5';
  t.after(() => {
    if (original === undefined) delete process.env.ANTHROPIC_MODEL;
    else process.env.ANTHROPIC_MODEL = original;
  });
  const calls: (RequestInit | undefined)[] = [];
  t.mock.method(globalThis, 'fetch', async (_input: unknown, init?: RequestInit) => {
    calls.push(init);
    return fakeResponse(200, { content: [{ type: 'tool_use', input: { type: 'stuck' } }] });
  });

  await withApiKey('sk-ant-test-dummy', async () => {
    await proposeAction('goal', DIGEST, []);
  });

  const body = JSON.parse(String(calls[0]?.body));
  assert.equal(body.model, 'claude-sonnet-5');
  assert.equal(body.output_config, undefined);
  assert.equal(body.fallbacks, undefined);
  assert.equal((calls[0]?.headers as Record<string, string>)['anthropic-beta'], undefined);
});

test('Haiku 5.5 is a current model: effort and the refusal fallback apply when it is chosen', async (t) => {
  const original = process.env.ANTHROPIC_MODEL;
  process.env.ANTHROPIC_MODEL = 'claude-haiku-5-5';
  t.after(() => {
    if (original === undefined) delete process.env.ANTHROPIC_MODEL;
    else process.env.ANTHROPIC_MODEL = original;
  });
  const calls: (RequestInit | undefined)[] = [];
  t.mock.method(globalThis, 'fetch', async (_input: unknown, init?: RequestInit) => {
    calls.push(init);
    return fakeResponse(200, { content: [{ type: 'tool_use', input: { type: 'stuck' } }] });
  });

  await withApiKey('sk-ant-test-dummy', async () => {
    await proposeAction('goal', DIGEST, []);
  });

  const body = JSON.parse(String(calls[0]?.body));
  assert.equal(body.model, 'claude-haiku-5-5');
  assert.deepEqual(body.tool_choice, { type: 'auto', disable_parallel_tool_use: true });
  assert.deepEqual(body.output_config, { effort: 'low' });
  assert.equal(body.fallbacks, 'default');
  assert.equal((calls[0]?.headers as Record<string, string>)['anthropic-beta'], 'server-side-fallback-2026-07-01');
});

test('a refusal is a turn failure, not a proposed action', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => fakeResponse(200, { stop_reason: 'refusal', content: [] }));

  await withApiKey('sk-ant-test-dummy', async () => {
    await assert.rejects(() => proposeAction('goal', DIGEST, []), (err: unknown) => {
      assert.ok(err instanceof ClaudeActionError);
      assert.match((err as Error).message, /declined/);
      return true;
    });
  });
});
