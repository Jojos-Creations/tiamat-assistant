/** What removing the Assistant clears: each store it keeps on this computer, one hook apiece, so one that fails stops none of the others. */
import './hostFixture.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ASSISTANT_FILES, registerAssistantRemoval } from '../main/electron/assistant-removal.js';
import { assistantKeys } from '../main/electron/assistant-keys.js';
import type { SecureStorage } from '../host-types.js';

type Hook = { addon: string; what: string; clear: () => void };

const ALL_FILES = [...ASSISTANT_FILES.keys, ...ASSISTANT_FILES.device, ...ASSISTANT_FILES.guardedSites, ...ASSISTANT_FILES.settings];

/** A data folder holding every file the Assistant writes, plus one of the Browser's own that removal must leave. */
function dataFolder(): string {
  const dir = mkdtempSync(join(tmpdir(), 'assistant-removal-'));
  for (const name of ALL_FILES) writeFileSync(join(dir, name), 'saved');
  writeFileSync(join(dir, 'prefs.json'), '{}');
  return dir;
}

/** The Assistant's hooks on fakes, registered through a context that only keeps them; what a Browser then does with each is its own to test. */
function hooks(over: { playbackFails?: boolean; userData?: string; keys?: { apply(): void } } = {}) {
  const calls: string[] = [];
  const registered: Hook[] = [];
  const userData = over.userData ?? dataFolder();
  registerAssistantRemoval(
    { userData, registerRemovalHook: (addon: string, what: string, clear: () => void) => (registered.push({ addon, what, clear }), () => {}) },
    {
      playback: { clear: () => (over.playbackFails ? (() => { throw new Error('disk'); })() : void calls.push('playback')) },
      keys: over.keys ?? { apply: () => void calls.push('apply') },
      signOut: () => void calls.push('signOut'),
      guardedSites: { clear: () => void calls.push('guarded') },
    },
  );
  /** What the Browser does with the hooks: runs every one and keeps what failed. */
  const runAll = (): string[] => registered.flatMap((h) => { try { h.clear(); return []; } catch (e) { return [`${h.what}: ${(e as Error).message}`]; } });
  return { calls, registered, runAll, userData };
}

test('removing the Assistant empties the saved runs and recordings, every AI key, the sign-in and device key, the guarded sites and its settings, each as a hook of its own so one that fails leaves the others cleared', () => {
  const ok = hooks();
  assert.deepEqual(ok.registered.map((h) => [h.addon, h.what]), [
    ['assistant', 'saved runs and recordings'],
    ['assistant', 'AI keys'],
    ['assistant', 'sign-in and device key'],
    ['assistant', 'guarded sites'],
    ['assistant', 'settings'],
  ]);
  assert.equal(readdirSync(ok.userData).length, ALL_FILES.length + 1, 'positive control: every file is there before removal');
  assert.deepEqual(ok.runAll(), []);
  assert.deepEqual(ok.calls, ['playback', 'apply', 'signOut', 'guarded']);
  assert.deepEqual(readdirSync(ok.userData), ['prefs.json'], "only the Browser's own file is left");

  const bad = hooks({ playbackFails: true });
  assert.deepEqual(bad.runAll(), ['saved runs and recordings: disk'], 'the failure names its store');
  assert.deepEqual(bad.calls, ['apply', 'signOut', 'guarded'], 'the other stores were still cleared');
  assert.deepEqual(readdirSync(bad.userData), ['prefs.json']);
});

test('a keyring that cannot be decrypted is deleted all the same, and the device key goes with the sign-in', () => {
  const userData = dataFolder();
  writeFileSync(join(userData, 'ai-keys.enc'), 'not a keyring this computer can open');
  const secure: SecureStorage = { available: () => true, encrypt: (t) => Buffer.from(t), decrypt: () => { throw new Error('cannot decrypt'); } };
  const keys = assistantKeys({ userData, secure });
  assert.deepEqual(keys.keyring().list(), [], 'control: the keyring reads as empty, which is what left the file behind before');
  const r = hooks({ userData, keys });
  assert.deepEqual(r.runAll(), []);
  assert.equal(existsSync(join(userData, 'ai-keys.enc')), false, 'the keyring file is gone, whatever it held');
  assert.equal(existsSync(join(userData, 'allowance-device.enc')), false, 'the device key is gone');
  assert.deepEqual(keys.keyring().list(), [], 'and nothing is read back from it');
});

test('a key file that cannot be deleted fails its hook by name and still leaves the loaded key out of memory', () => {
  const userData = dataFolder();
  // A folder in the keyring's place: rmSync without `recursive` refuses to delete it.
  rmSync(join(userData, 'ai-keys.enc'));
  mkdirSync(join(userData, 'ai-keys.enc'));
  const r = hooks({ userData });
  assert.deepEqual(r.runAll(), ['AI keys: could not delete ai-keys.enc']);
  assert.ok(r.calls.includes('apply'), 'the acting loop is pointed at what the keyring holds now');
  assert.equal(existsSync(join(userData, 'byok-api-key.enc')), false, 'the other key file was still deleted');
  assert.equal(existsSync(join(userData, 'allowance-device.enc')), false, 'and the other hooks still ran');
});
