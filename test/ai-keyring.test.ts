/**
 * main/electron/ai-keyring.ts and main/ipc/ai-key-handlers.ts: one sealed file per computer, the old single-key file
 * carried over, and a key that fails its check never stored. Sealing is a reversible stand-in, so the test reads
 * what a real `safeStorage` would hide.
 */

import './hostFixture.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openAiKeyring } from '../main/electron/ai-keyring.js';
import { registerAiKeyHandlers, type SaveKeyResult } from '../main/ipc/ai-key-handlers.js';
import type { HostIpc } from '../host-types.js';
import type { SecureStorage } from '../host-types.js';

const fill = (n: number) => 'x'.repeat(n);

function fakeSecure(available = true): SecureStorage {
  return {
    available: () => available,
    encrypt: (text) => Buffer.from(`sealed:${text}`),
    decrypt: (data) => {
      const s = data.toString();
      if (!s.startsWith('sealed:')) throw new Error('not sealed');
      return s.slice('sealed:'.length);
    },
  };
}

function paths() {
  const dir = mkdtempSync(join(tmpdir(), 'ai-keys-'));
  return { path: join(dir, 'ai-keys.enc'), legacy: join(dir, 'byok-api-key.enc') };
}

test('the old single Anthropic key moves into the keyring, active, and the old file is removed', () => {
  const { path, legacy } = paths();
  const key = `sk-ant-api03-${fill(93)}AA`;
  writeFileSync(legacy, fakeSecure().encrypt(key));
  const ring = openAiKeyring(path, legacy, fakeSecure());
  assert.deepEqual(ring.active(), { company: 'anthropic', key, model: 'claude-haiku-5-5' });
  assert.equal(existsSync(legacy), false, 'no second copy left to bring a removed key back');
  assert.equal(existsSync(path), true);
  ring.remove('anthropic');
  assert.equal(openAiKeyring(path, legacy, fakeSecure()).active(), null);
});

test('a version-1 file written by hand still reads, so an older keyring keeps working', () => {
  const { path, legacy } = paths();
  const file = { version: 1, active: 'groq', keys: { groq: 'gk-1', bogus: 'dropped' }, models: { groq: 'llama-4-scout' } };
  writeFileSync(path, fakeSecure().encrypt(JSON.stringify(file)).toString('base64'));
  const ring = openAiKeyring(path, legacy, fakeSecure());
  assert.deepEqual(ring.list(), [{ company: 'groq', last4: 'gk-1', active: true, model: 'llama-4-scout' }]);
});

test('the first saved key is active, a later one waits, and removing the active one passes it on', () => {
  const { path, legacy } = paths();
  const ring = openAiKeyring(path, legacy, fakeSecure());
  ring.save('anthropic', 'a-key-1234');
  ring.save('openai', 'o-key-5678', 'gpt-5-mini');
  assert.deepEqual(ring.list().map((k) => [k.company, k.active, k.last4]), [['anthropic', true, '1234'], ['openai', false, '5678']]);
  ring.activate('openai');
  assert.deepEqual(ring.active(), { company: 'openai', key: 'o-key-5678', model: 'gpt-5-mini' });
  ring.remove('openai');
  assert.equal(ring.active()?.company, 'anthropic');
  assert.throws(() => ring.activate('gemini'), /not saved/);
});

test('the file on disk never holds a key in the clear', () => {
  const { path, legacy } = paths();
  openAiKeyring(path, legacy, fakeSecure()).save('xai', 'plain-secret-value');
  assert.equal(readFileSync(path, 'utf8').includes('plain-secret-value'), false);
});

test('without real secure storage nothing is saved, and a newer file is left untouched', () => {
  const { path, legacy } = paths();
  assert.throws(() => openAiKeyring(path, legacy, fakeSecure(false)).save('openai', 'k'), /no secure storage/);
  assert.equal(existsSync(path), false);
  const newer = fakeSecure().encrypt(JSON.stringify({ version: 2, active: 'openai', keys: { openai: 'k' } })).toString('base64');
  writeFileSync(path, newer);
  const ring = openAiKeyring(path, legacy, fakeSecure());
  assert.equal(ring.active()?.company, 'openai', 'a newer file still reads');
  assert.throws(() => ring.save('groq', 'g'), /newer Tiamat Browser/);
  assert.equal(readFileSync(path, 'utf8'), newer);
});

test('a keyring that cannot be read is never overwritten, and reads again once it can', () => {
  const { path, legacy } = paths();
  const secure = fakeSecure();
  openAiKeyring(path, legacy, secure).save('openai', 'sk-saved');
  const before = readFileSync(path, 'utf8');
  let locked = true;
  const lockable: SecureStorage = { ...secure, decrypt: (data) => (locked ? (() => { throw new Error('keychain locked'); })() : secure.decrypt(data)) };
  const ring = openAiKeyring(path, legacy, lockable);
  assert.deepEqual(ring.list(), []);
  assert.throws(() => ring.save('groq', 'g'), /could not be read/);
  assert.throws(() => ring.remove('openai'), /could not be read/);
  assert.throws(() => ring.activate('openai'), /not saved|could not be read/);
  assert.equal(readFileSync(path, 'utf8'), before, 'the file is untouched');
  locked = false;
  assert.equal(ring.active()?.key, 'sk-saved');
  ring.save('groq', 'g');
  assert.equal(ring.list().length, 2);
});

function handlers(fetchImpl: typeof fetch) {
  const { path, legacy } = paths();
  const ring = openAiKeyring(path, legacy, fakeSecure());
  const routes = new Map<string, (...args: unknown[]) => unknown>();
  const ipc = { handle: (ch: string, fn: (...args: unknown[]) => unknown) => routes.set(ch, fn), on: () => {} } as unknown as HostIpc;
  let applied = 0;
  registerAiKeyHandlers(ipc, { keyring: () => ring, apply: () => applied++, fetchImpl });
  const call = (ch: string, ...args: unknown[]) => routes.get(ch)!({}, ...args);
  return { ring, call, applied: () => applied };
}

const ok = (body: unknown) => (async () => new Response(JSON.stringify(body), { status: 200 })) as typeof fetch;

test('save checks the key, picks the model from the list, and the list never carries the key', async () => {
  const h = handlers(ok({ data: [{ id: 'llama-4-scout-17b' }, { id: 'openai/gpt-oss-120b' }] }));
  const key = `gsk_${fill(40)}`;
  const result = (await h.call('keys:save', key)) as SaveKeyResult;
  assert.deepEqual(result, { saved: true, company: 'groq' });
  assert.equal(h.applied(), 1);
  const listed = (await h.call('keys:list')) as unknown[];
  assert.deepEqual(listed, [{ company: 'groq', last4: 'xxxx', active: true, model: 'openai/gpt-oss-120b' }]);
  assert.equal(JSON.stringify(listed).includes(key), false);
});

test('a refused key, an admin key and an unknown one are never stored', async () => {
  const h = handlers((async () => new Response('{}', { status: 401 })) as typeof fetch);
  assert.deepEqual(await h.call('keys:save', `sk-proj-${fill(40)}`), { saved: false, message: "OpenAI didn't accept that key." });
  assert.match(((await h.call('keys:save', `sk-ant-admin01-${fill(40)}`)) as { message: string }).message, /admin key/);
  assert.match(((await h.call('keys:save', 'mystery-key')) as { message: string }).message, /Pick the company/);
  assert.deepEqual(h.ring.list(), []);
  assert.equal(h.applied(), 0);
});

test('a picked company overrides the guess from the shape', async () => {
  const seen: string[] = [];
  const h = handlers((async (url: string | URL | Request) => {
    seen.push(String(url));
    return new Response('{"data":[{"id":"deepseek-flash"}]}', { status: 200 });
  }) as typeof fetch);
  await h.call('keys:save', `sk-${fill(40)}`, 'deepseek');
  assert.deepEqual(seen, ['https://api.deepseek.com/models'], 'only the picked company sees the key');
  assert.equal(h.ring.active()?.company, 'deepseek');
});

test('a key whose company offers no model with a known price is not stored', async () => {
  const h = handlers(ok({ data: [{ id: 'gpt-9-unpriced' }] }));
  const result = (await h.call('keys:save', `sk-proj-${fill(40)}`)) as SaveKeyResult;
  assert.deepEqual(result, { saved: false, message: "Tiamat Browser doesn't know the prices of OpenAI's current models yet. Update Tiamat Browser and try again." });
  assert.deepEqual(h.ring.list(), []);
  assert.equal(h.applied(), 0);
});

test('a pasted key never saves an AI on this computer, which is picked in its own row', async () => {
  const seen: string[] = [];
  const h = handlers((async (url: string | URL | Request) => {
    seen.push(String(url));
    return new Response('{"data":[{"id":"qwen3:4b"}]}', { status: 200 });
  }) as typeof fetch);
  const result = (await h.call('keys:save', 'anything', 'ollama')) as { saved: boolean; message: string };
  assert.equal(result.saved, false);
  assert.match(result.message, /needs no key/);
  assert.deepEqual(seen, []);
  assert.deepEqual(h.ring.list(), []);
});
