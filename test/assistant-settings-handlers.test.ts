/** The Assistant's settings channels, and the keyring the add-on and the Browser's removal of it share. */
import './hostFixture.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerAssistantSettingsHandlers } from '../main/ipc/assistant-settings-handlers.js';
import { assistantKeys } from '../main/electron/assistant-keys.js';
import { createActModelSetting } from '../main/electron/act-model-setting.js';
import { createConsentSetting } from '../main/electron/consent-setting.js';
import type { HostIpc } from '../host-types.js';
import type { SecureStorage } from '../host-types.js';

type Handler = (event: unknown, ...args: unknown[]) => unknown;

function register(overrides: { key?: string | null; funded?: boolean; canChoose?: () => boolean | Promise<boolean> } = {}) {
  const handlers = new Map<string, Handler>();
  const host = { handle: (c: string, fn: Handler) => void handlers.set(c, fn), on: () => {} } as unknown as HostIpc;
  const files = new Map<string, unknown>();
  const applied: Array<string | null> = [];
  const actModel = createActModelSetting({
    load: () => (files.get('act-model.json') as string | undefined) ?? null,
    save: (m) => void files.set('act-model.json', m),
    apply: (m) => void applied.push(m),
  });
  const consent = createConsentSetting({
    load: () => (files.get('consent.json') as boolean | undefined) ?? null,
    save: (on) => void files.set('consent.json', on),
    apply: () => {},
  });
  registerAssistantSettingsHandlers(host, {
    loadByokApiKey: () => overrides.key ?? null,
    allowanceFunded: () => overrides.funded === true,
    actModel,
    actEffort: { get: () => null, set: () => {} },
    consent,
    canChooseModel: overrides.canChoose ?? (() => false),
  });
  const call = (c: string, ...a: unknown[]) => handlers.get(c)!({}, ...a);
  return { call, handlers, files, applied };
}

test('byok:status says whether a key is set and never returns it', async () => {
  const none = register();
  assert.deepEqual(await none.call('byok:status'), { hasKey: false, envKey: Boolean(process.env.ANTHROPIC_API_KEY?.trim()), funded: false });
  const some = register({ key: 'sk-secret', funded: true });
  const status = (await some.call('byok:status')) as Record<string, unknown>;
  assert.equal(status.hasKey, true, 'positive control');
  assert.equal(status.funded, true);
  assert.ok(!JSON.stringify(status).includes('sk-secret'));
});

test('the model and consent choices are saved and applied; an unknown model is refused', async () => {
  const r = register({ canChoose: async () => true });
  assert.equal(await r.call('model:can-choose'), true);
  assert.equal(await r.call('model:get'), null);
  await assert.rejects(async () => r.call('model:set', 'no-such-model'), /Unknown model/);
  assert.equal(r.files.has('act-model.json'), false, 'nothing is saved for a refused model');
  await assert.rejects(async () => r.call('consent:set', 'yes'), /on or off/);
  r.call('consent:set', true);
  assert.equal(r.call('consent:get'), true);
  assert.equal(register().call('model:can-choose') instanceof Promise, true);
  assert.equal(await register().call('model:can-choose'), false, 'free and guest runs cannot choose');
});

function fakeSecure(): SecureStorage {
  return { available: () => true, encrypt: (t) => Buffer.from(`sealed:${t}`), decrypt: (b) => b.toString().replace(/^sealed:/, '') };
}

test('one keyring per user-data folder is shared by whoever asks, and it reads the same files as before', () => {
  const dir = mkdtempSync(join(tmpdir(), 'keys-'));
  const other = mkdtempSync(join(tmpdir(), 'keys-'));
  const secure = fakeSecure();
  const keys = assistantKeys({ userData: dir, secure });
  assert.equal(assistantKeys({ userData: dir, secure }), keys, 'the add-on and its removal reach the same object');
  assert.notEqual(assistantKeys({ userData: other, secure }), keys, 'another folder has its own');
  assert.equal(keys.keyring().active(), null, 'positive control: empty before a save');
  keys.keyring().save('anthropic', 'sk-ant-test-1234');
  assert.equal(keys.keyring().active()?.key, 'sk-ant-test-1234');
  // The file name is the one earlier builds wrote, so an existing keyring still loads.
  const reopened = assistantKeys({ userData: dir, secure });
  assert.equal(reopened.keyring().list().length, 1);
  assert.doesNotThrow(() => reopened.apply());
});
