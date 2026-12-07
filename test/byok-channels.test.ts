/** A key reaches the keyring only through keys:save, which checks it first; nothing in the Assistant offers an unchecked save or clear. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const FILES = ['../main/ipc/assistant-settings-handlers.ts', '../renderer/assistantApi.ts'];
const UNCHECKED = /'byok:save'|'byok:clear'/;

test('neither the Assistant\'s main-process handlers nor its renderer api offer an unchecked way to save or clear a key', () => {
  for (const file of FILES) {
    const text = readFileSync(new URL(file, import.meta.url), 'utf8');
    assert.match(text, /'byok:status'/, `${file}: positive control, the status channel is still found`);
    assert.doesNotMatch(text, UNCHECKED, file);
  }
});

test('a plant of either unchecked channel in either file is found (positive control)', () => {
  for (const file of FILES) {
    const text = readFileSync(new URL(file, import.meta.url), 'utf8');
    for (const channel of ['byok:save', 'byok:clear']) {
      assert.match(`${text}\nhost.handle('${channel}', () => {});`, UNCHECKED, `${file} with ${channel} planted`);
    }
  }
});
