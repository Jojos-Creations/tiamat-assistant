/**
 * The Assistant's model choice: the setting persists and reaches the request addons/assistant/act/claude.ts sends, and the
 * Haiku default is what a run uses when nothing was chosen. Electron-free, so it runs under plain tsx.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  canChooseActModel,
  chosenActChoice,
  currentActEffort,
  currentActModel,
  DEFAULT_MODEL,
  fallbackModelFor,
  proposeAction,
  setActEffort,
  setActModel,
  setPaidAllowance,
} from '../act/claude.js';
import { createActEffortSetting, createActModelSetting } from '../main/electron/act-model-setting.js';
import type { ActionDigest } from '../act/types.js';

const DIGEST: ActionDigest = { url: 'https://example.com/', title: 't', excerpt: 'e', elements: [] };

/** Runs one proposeAction against a mocked fetch and returns the model the request named. */
async function modelSent(t: import('node:test').TestContext, opts: Parameters<typeof proposeAction>[3] = {}): Promise<string> {
  const bodies: string[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
    bodies.push(String(init?.body));
    return { ok: true, status: 200, statusText: 'OK', json: async () => ({ content: [{ type: 'tool_use', input: { type: 'stuck' } }] }) } as Response;
  });
  const key = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'sk-ant-test-dummy';
  try {
    await proposeAction('goal', DIGEST, [], opts);
  } finally {
    if (key === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = key;
  }
  return JSON.parse(bodies[0]!).model as string;
}

function withoutEnvModel(t: import('node:test').TestContext): void {
  const original = process.env.ANTHROPIC_MODEL;
  delete process.env.ANTHROPIC_MODEL;
  t.after(() => {
    setActModel(null);
    if (original !== undefined) process.env.ANTHROPIC_MODEL = original;
  });
}

test('with nothing chosen a run uses Haiku', async (t) => {
  withoutEnvModel(t);
  assert.equal(DEFAULT_MODEL, 'claude-haiku-5-5');
  assert.equal(await modelSent(t), 'claude-haiku-5-5');
});

test('the chosen model reaches the request, ahead of ANTHROPIC_MODEL, and clearing it goes back', async (t) => {
  withoutEnvModel(t);
  process.env.ANTHROPIC_MODEL = 'claude-sonnet-5-5';
  assert.equal(await modelSent(t), 'claude-sonnet-5-5', 'positive control: the env model applies when nothing is chosen');
  setActModel('claude-opus-5-5');
  t.mock.reset();
  assert.equal(await modelSent(t), 'claude-opus-5-5');
  setActModel(null);
  t.mock.reset();
  assert.equal(await modelSent(t), 'claude-sonnet-5-5');
});

test('a per-call model overrides the chosen one, which is how a stuck turn goes to the fallback', async (t) => {
  withoutEnvModel(t);
  setActModel('claude-haiku-5-5');
  assert.equal(await modelSent(t, { model: 'claude-sonnet-5-5' }), 'claude-sonnet-5-5');
  assert.equal(fallbackModelFor('claude-haiku-5-5'), 'claude-sonnet-5-5');
  assert.equal(fallbackModelFor('claude-sonnet-5-5'), null);
  assert.equal(fallbackModelFor('claude-opus-5-5'), null);
});

function memoryStore(initial: string | null) {
  const state = { saved: initial, applied: [] as (string | null)[], saves: 0 };
  return {
    state,
    store: {
      load: () => state.saved,
      save: (m: string) => {
        state.saved = m;
        state.saves += 1;
      },
      apply: (m: string | null) => void state.applied.push(m),
    },
  };
}

test('the model setting persists, is applied at startup from what was saved, and on every change', (t) => {
  const { state, store } = memoryStore(null);
  const first = createActModelSetting(store);
  first.hydrate();
  assert.deepEqual(state.applied, [null], 'nothing saved: the default stays');
  first.set('claude-opus-5-5');
  assert.equal(state.saved, 'claude-opus-5-5');
  assert.deepEqual(state.applied, [null, 'claude-opus-5-5'], 'a change reaches the acting loop at once');
  assert.equal(first.get(), 'claude-opus-5-5');

  // The next launch reads what the last one saved and hands it to the acting loop.
  withoutEnvModel(t);
  const second = createActModelSetting({ ...store, apply: setActModel });
  second.hydrate();
  return modelSent(t).then((model) => assert.equal(model, 'claude-opus-5-5'));
});

test('an unknown model is refused and neither saved nor applied; an unknown saved one is ignored', () => {
  const { state, store } = memoryStore('gpt-9');
  const setting = createActModelSetting(store);
  assert.equal(setting.get(), null, 'a stale or tampered file reads as unset');
  setting.hydrate();
  assert.deepEqual(state.applied, [null]);
  assert.throws(() => setting.set('claude-opus-9'), /Unknown model/);
  assert.throws(() => setting.set(42), /Unknown model/);
  assert.equal(state.saves, 0);
  assert.deepEqual(state.applied, [null]);
});

test('the chosen effort reaches a request on the person\'s own key; nothing chosen sends low', async (t) => {
  withoutEnvModel(t);
  t.after(() => setActEffort(null));
  const effortSent = async () => {
    const bodies: string[] = [];
    t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
      bodies.push(String(init?.body));
      return { ok: true, status: 200, statusText: 'OK', json: async () => ({ content: [{ type: 'tool_use', input: { type: 'stuck' } }] }) } as Response;
    });
    process.env.ANTHROPIC_API_KEY = 'sk-ant-test-dummy';
    try {
      await proposeAction('goal', DIGEST, []);
    } finally {
      delete process.env.ANTHROPIC_API_KEY;
      t.mock.reset();
    }
    return JSON.parse(bodies[0]!).output_config.effort as string;
  };
  const key = process.env.ANTHROPIC_API_KEY;
  t.after(() => {
    if (key !== undefined) process.env.ANTHROPIC_API_KEY = key;
  });
  assert.equal(await effortSent(), 'low');
  setActEffort('high');
  assert.equal(await effortSent(), 'high');
});

test('without a key of their own or bought tokens, a stored choice does not apply; with bought tokens it does', (t) => {
  withoutEnvModel(t);
  const key = process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  t.after(() => {
    setActEffort(null);
    setPaidAllowance(false);
    if (key !== undefined) process.env.ANTHROPIC_API_KEY = key;
  });
  setActModel('claude-opus-5-5');
  setActEffort('high');
  assert.equal(canChooseActModel(), false);
  assert.equal(currentActModel(), 'claude-haiku-5-5', 'a free run is on the default model');
  assert.equal(currentActEffort(), 'low');
  assert.deepEqual(chosenActChoice(), { model: 'claude-opus-5-5', effort: 'high' }, 'the choice still goes to the server, which decides');
  setPaidAllowance(true);
  assert.equal(canChooseActModel(), true);
  assert.equal(currentActModel(), 'claude-opus-5-5');
  assert.equal(currentActEffort(), 'high');
});

test('the effort setting persists, is applied, and refuses levels outside the list', () => {
  const state = { saved: 'max' as string | null, applied: [] as (string | null)[] };
  const setting = createActEffortSetting({ load: () => state.saved, save: (e) => void (state.saved = e), apply: (e) => void state.applied.push(e) });
  assert.equal(setting.get(), null, 'a level the app does not offer reads as unset');
  setting.hydrate();
  setting.set('medium');
  assert.deepEqual(state.applied, [null, 'medium']);
  assert.equal(setting.get(), 'medium');
  assert.throws(() => setting.set('max'), /Unknown speed setting/);
  assert.throws(() => setting.set('xhigh'), /Unknown speed setting/);
});
