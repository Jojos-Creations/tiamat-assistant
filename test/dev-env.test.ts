/**
 * The development variables (act/dev-env.ts): an unpackaged app reads them, a packaged one ignores every one, so the
 * environment cannot move the person's key and page text to another server, raise a run's spend, or change its limits.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { devEnv, isPackagedApp, setPackaged } from '../act/dev-env.js';
import { proposeAction, ClaudeActionError, currentActModel, setActModel, setByokApiKey, usingOwnKey, DEFAULT_MODEL, type ClaudeCallStats } from '../act/claude.js';
import { companyTurn } from '../act/company-turn.js';
import { buildMessagesBody } from '../act/prompt.js';
import type { ActionDigest } from '../act/types.js';
import { resolveAllowanceSettings } from '../main/electron/allowance-settings.js';
import { RunSpend } from '../main/electron/act-run-spend.js';
import { perTurnTimeoutMs } from '../main/electron/act-run-limits.js';
import { scriptInput } from '../main/electron/script-input.js';
import { registerAssistantSettingsHandlers } from '../main/ipc/assistant-settings-handlers.js';
import type { HostIpc } from '../host-types.js';

const DIGEST: ActionDigest = {
  url: 'https://example.com/form',
  title: 'Example form',
  excerpt: 'A short example page with one button.',
  elements: [{ ref: 'r1', role: 'button', name: 'Submit', visible: true, enabled: true }],
};

/** Runs fn with `vars` in the environment and the app packaged or not, then puts both back. */
async function withEnv<T>(vars: Record<string, string>, packaged: boolean, fn: () => T | Promise<T>): Promise<T> {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
  setPackaged(packaged);
  try {
    return await fn();
  } finally {
    setPackaged(null);
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

const okReply = (): Response =>
  ({ ok: true, status: 200, statusText: 'OK', json: async () => ({ content: [{ type: 'tool_use', input: { type: 'stuck' } }] }) }) as Response;

test('devEnv answers in an unpackaged app and is empty in a packaged one; plain node counts as unpackaged until told', () => {
  const env = { SOME_SWITCH: 'on' };
  assert.equal(devEnv('SOME_SWITCH', env, false), 'on', 'positive control: an unpackaged app reads it');
  assert.equal(devEnv('SOME_SWITCH', env, true), undefined);
  assert.equal(isPackagedApp(), false, 'this test runs under plain node, not Electron');
  setPackaged(true);
  try {
    assert.equal(isPackagedApp(), true);
    assert.equal(devEnv('SOME_SWITCH', env), undefined, 'the default follows what the add-on said');
  } finally {
    setPackaged(null);
  }
  assert.equal(devEnv('SOME_SWITCH', env), 'on');
});

test('ANTHROPIC_BASE_URL moves the request only in an unpackaged app; a packaged one always calls Anthropic', async (t) => {
  const urls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
    urls.push(String(input));
    return okReply();
  });
  setByokApiKey('sk-ant-saved-key');
  try {
    const stand = { ANTHROPIC_BASE_URL: 'http://127.0.0.1:9/stand-in' };
    await withEnv(stand, false, () => proposeAction('goal', DIGEST, []));
    await withEnv(stand, true, () => proposeAction('goal', DIGEST, []));
  } finally {
    setByokApiKey(null);
  }
  assert.deepEqual(urls, ['http://127.0.0.1:9/stand-in/v1/messages', 'https://api.anthropic.com/v1/messages']);
});

test('ANTHROPIC_API_KEY and ANTHROPIC_MODEL are the key and model only in an unpackaged app', async (t) => {
  const keys: string[] = [];
  t.mock.method(globalThis, 'fetch', async (_input: string | URL | Request, init?: RequestInit) => {
    keys.push((init?.headers as Record<string, string>)['x-api-key']!);
    return okReply();
  });
  setActModel(null);
  const vars = { ANTHROPIC_API_KEY: 'sk-ant-from-env', ANTHROPIC_MODEL: 'claude-sonnet-5' };
  await withEnv(vars, false, async () => {
    assert.equal(usingOwnKey(), true);
    assert.equal(currentActModel(), 'claude-sonnet-5');
    await proposeAction('goal', DIGEST, []);
  });
  assert.deepEqual(keys, ['sk-ant-from-env'], 'positive control: an unpackaged app sends the environment key');
  await withEnv(vars, true, async () => {
    assert.equal(usingOwnKey(), false);
    assert.equal(currentActModel(), DEFAULT_MODEL);
    await assert.rejects(() => proposeAction('goal', DIGEST, []), ClaudeActionError);
  });
  assert.equal(keys.length, 1, 'a packaged app sent nothing with the environment key');
});

test('SB_ALLOWANCE_URL overrides the baked server only in an unpackaged app', () => {
  const baked = { allowanceUrl: 'https://baked.example', googleClientId: 'gid', providers: ['google'] };
  const env = { SB_ALLOWANCE_URL: 'https://elsewhere.example', SB_ALLOWANCE_PROVIDERS: 'email', SB_GOOGLE_CLIENT_ID: 'other' };
  assert.equal(resolveAllowanceSettings(env, baked, false)?.serverUrl, 'https://elsewhere.example');
  assert.deepEqual(resolveAllowanceSettings(env, baked, true), { serverUrl: 'https://baked.example', googleClientId: 'gid', listedProviders: ['google'] });
  assert.equal(resolveAllowanceSettings(env, null, true), null, 'a packaged app with nothing baked has no server, whatever the environment says');
});

test('the spend limit, turn timeout and script-only input come from the environment only in an unpackaged app', async () => {
  const vars = { ACT_RUN_LIMIT_USD: '0.0000001', ACT_TURN_TIMEOUT_MS: '99999', ACT_SCRIPT_INPUT: '1' };
  const overSpent = () => {
    const spend = new RunSpend();
    const stats: ClaudeCallStats = { ms: 1, inputTokens: 4, outputTokens: 0, raw: null };
    spend.add('claude-haiku-5-5', stats);
    return spend.wouldExceed('claude-haiku-5-5');
  };
  await withEnv(vars, false, () => {
    assert.equal(overSpent(), true, 'positive control: a 100-nanodollar limit stops the next turn');
    assert.equal(perTurnTimeoutMs(), 99999);
    assert.equal(scriptInput(), true);
  });
  await withEnv(vars, true, () => {
    assert.equal(overSpent(), false, 'the app keeps its own limit');
    assert.equal(perTurnTimeoutMs(), 15_000);
    assert.equal(scriptInput(), false);
  });
});

test('byok:status reports an environment key only in an unpackaged app', async () => {
  const handlers = new Map<string, (e: unknown) => unknown>();
  const host = { handle: (c: string, fn: (e: unknown) => unknown) => void handlers.set(c, fn), on: () => {} } as unknown as HostIpc;
  const setting = { get: () => null, set: () => {} };
  registerAssistantSettingsHandlers(host, {
    loadByokApiKey: () => null,
    allowanceFunded: () => false,
    actModel: setting,
    actEffort: setting,
    consent: { get: () => false, set: () => {} },
    canChooseModel: () => false,
  });
  const status = () => handlers.get('byok:status')!({}) as { envKey: boolean };
  await withEnv({ ANTHROPIC_API_KEY: 'sk-ant-from-env' }, false, () => assert.equal(status().envKey, true));
  await withEnv({ ANTHROPIC_API_KEY: 'sk-ant-from-env' }, true, () => assert.equal(status().envKey, false));
});

test('OPENAI_BASE_URL cannot move an OpenAI turn: the provider is given its own address', async () => {
  // The OpenAI provider documents that it reads OPENAI_BASE_URL when no baseURL is passed; company-turn.ts passes one.
  const seen: string[] = [];
  const fetchImpl = (async (url: string | URL | Request) => {
    seen.push(String(url));
    return new Response('{"error":{"message":"nope"}}', { status: 500, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  const body = buildMessagesBody('m', { goal: 'click submit', digest: DIGEST, history: [], canLook: false });
  await withEnv({ OPENAI_BASE_URL: 'https://elsewhere.example/v1' }, false, async () => {
    await assert.rejects(() => companyTurn('openai', 'test-key', 'some-model', body, { fetchImpl }));
  });
  assert.equal(seen.length, 1);
  assert.ok(seen[0]!.startsWith('https://api.openai.com/v1/'), seen[0]);
});
