/** What removing the Assistant clears: each store it keeps on this computer, one hook apiece, so one that fails stops none of the others. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerAssistantRemoval } from '../main/electron/assistant-removal.js';

type Hook = { addon: string; what: string; clear: () => void };

/** The Assistant's hooks on fakes, registered through a context that only keeps them; what a Browser then does with each is its own to test. */
function hooks(over: { playbackFails?: boolean; keyFails?: string } = {}) {
  const calls: string[] = [];
  const registered: Hook[] = [];
  const keys = ['anthropic', 'openai'];
  registerAssistantRemoval(
    { registerRemovalHook: (addon: string, what: string, clear: () => void) => (registered.push({ addon, what, clear }), () => {}) },
    {
      playback: { clear: () => (over.playbackFails ? (() => { throw new Error('disk'); })() : void calls.push('playback')) },
      keys: {
        keyring: () => ({ list: () => keys.map((company) => ({ company })) as never, remove: (c: string) => (c === over.keyFails ? (() => { throw new Error('keychain'); })() : void calls.push(`key:${c}`)) }),
        apply: () => void calls.push('apply'),
      },
      signOut: () => void calls.push('signOut'),
      guardedSites: { clear: () => void calls.push('guarded') },
    },
  );
  /** What the Browser does with the hooks: runs every one and keeps what failed. */
  const runAll = (): string[] => registered.flatMap((h) => { try { h.clear(); return []; } catch (e) { return [`${h.what}: ${(e as Error).message}`]; } });
  return { calls, registered, runAll };
}

test('removing the Assistant empties the saved runs and recordings, every AI key, the sign-in and the guarded sites, each as a hook of its own so one that fails leaves the others cleared', () => {
  const ok = hooks();
  assert.deepEqual(ok.registered.map((h) => [h.addon, h.what]), [['assistant', 'saved runs and recordings'], ['assistant', 'AI keys'], ['assistant', 'sign-in'], ['assistant', 'guarded sites']]);
  assert.deepEqual(ok.runAll(), []);
  assert.deepEqual(ok.calls, ['playback', 'key:anthropic', 'key:openai', 'apply', 'signOut', 'guarded']);

  const bad = hooks({ playbackFails: true });
  assert.deepEqual(bad.runAll(), ['saved runs and recordings: disk'], 'the failure names its store');
  assert.deepEqual(bad.calls, ['key:anthropic', 'key:openai', 'apply', 'signOut', 'guarded'], 'the other stores were still cleared');
});

test('a key that cannot be removed still leaves the loaded key out of memory', () => {
  const bad = hooks({ keyFails: 'anthropic' });
  assert.deepEqual(bad.runAll(), ['AI keys: keychain']);
  assert.ok(bad.calls.includes('apply'), 'the acting loop is pointed at what the keyring holds now');
});
