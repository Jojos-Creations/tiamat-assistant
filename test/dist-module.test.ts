/** The tools that load the acting loop's compiled modules find them by name, and refuse to run when one is missing or ambiguous. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { findDistModule, importDist } from '../tools/dist-module.mjs';

function dist(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'dist-module-'));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}

test('a module is found in the Browser folder and in an add-on folder alike', () => {
  const dir = dist({ 'electron/actuate.js': '', 'addons/assistant/main/electron/digest-script.js': '' });
  try {
    assert.equal(findDistModule(dir, 'actuate.js'), path.join(dir, 'electron', 'actuate.js'));
    assert.equal(findDistModule(dir, 'digest-script.js'), path.join(dir, 'addons', 'assistant', 'main', 'electron', 'digest-script.js'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a missing module stops the tool with a message that says to build, instead of running against nothing', () => {
  const dir = dist({ 'electron/actuate.js': '' });
  try {
    assert.throws(() => findDistModule(dir, 'digest-script.js'), /digest-script\.js is not under .*build/);
    assert.throws(() => findDistModule(path.join(dir, 'absent'), 'actuate.js'), /actuate\.js is not under/);
    assert.equal(findDistModule(dir, 'actuate.js'), path.join(dir, 'electron', 'actuate.js'), 'positive control: the same call finds the file that is there');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('two modules of one name are refused rather than picked between, and a name is matched whole', () => {
  const dir = dist({ 'electron/actuate.js': '', 'addons/assistant/main/electron/actuate.js': '', 'electron/reactuate.js': '', 'electron/node_modules/x/digest-script.js': '' });
  try {
    assert.throws(() => findDistModule(dir, 'actuate.js'), /ambiguous/);
    assert.equal(findDistModule(dir, 'reactuate.js'), path.join(dir, 'electron', 'reactuate.js'));
    assert.throws(() => findDistModule(dir, 'digest-script.js'), /is not under/, 'a package inside node_modules is not a module of the build');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('importDist loads the file it found', async () => {
  const dir = dist({ 'addons/assistant/main/electron/answer.js': 'export const answer = 42;\n' });
  try {
    assert.equal(((await importDist('answer.js', dir)) as { answer: number }).answer, 42);
    await assert.rejects(importDist('nothing.js', dir), /not under/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
