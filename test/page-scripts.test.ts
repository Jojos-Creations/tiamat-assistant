/**
 * The Browser's phone tests load these scripts from a JSON its own tool writes out of a checkout of this repository, and
 * fails its release when that JSON is stale. That tool bundles each source below on its own and reads the named export,
 * so these hold the paths and names it relies on, and that the scripts build with nothing of the Browser beside them.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { PAGE_SCRIPTS, renderPageScripts } from '../tools/page-scripts.mjs';

test('the five page scripts the Browser exports are named as it expects, and each is a script with a body', async () => {
  assert.deepEqual(Object.keys(PAGE_SCRIPTS), ['DIGEST_SCRIPT', 'FIND_BY_REF_FN', 'SCRIPT_CLICK_BODY', 'SCRIPT_FILL_BODY', 'SCRIPT_ENTER']);
  const { text } = await renderPageScripts();
  const scripts = JSON.parse(text) as Record<string, string>;
  assert.deepEqual(Object.keys(scripts), Object.keys(PAGE_SCRIPTS));
  for (const [name, body] of Object.entries(scripts)) assert.ok(body.length > 100, `${name} has a body (${body.length} characters)`);
  assert.match(scripts.SCRIPT_CLICK_BODY!, /el\.click\(\)/, 'control: the click body is the one that clicks');
});

test('building the scripts twice gives the same text, and every file the bundle read is in this repository', async () => {
  const first = await renderPageScripts();
  const second = await renderPageScripts();
  assert.equal(first.text, second.text);
  assert.ok(first.files.includes('act/digest.ts'), `control: the digest script's own imports are read (${first.files.length} files)`);
  assert.ok(first.files.every((f) => !f.startsWith('..') && !f.includes('node_modules')), 'nothing outside the source folders is bundled into a script');
});

test('the tool the release step runs prints the hash of the text the sources produce', async () => {
  const { text } = await renderPageScripts();
  const out = execFileSync(process.execPath, ['tools/page-scripts.mjs'], { cwd: new URL('..', import.meta.url), encoding: 'utf8' });
  assert.ok(out.includes(createHash('sha256').update(text).digest('hex')), out);
});
