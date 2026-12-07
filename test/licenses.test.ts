/**
 * The root LICENSE is the Mozilla Public License 2.0 text byte for byte and the manifest names its SPDX id. server/ is
 * private and carries its own proprietary notice, so the MPL never claims it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (name: string): string => readFileSync(fileURLToPath(new URL(`../${name}`, import.meta.url)), 'utf8');

const MPL_2_0_SHA256 = '3f3d9e0024b1921b067d6f7f88deb4a60cbe7a78e76c64e3f1d7fc3b779b9d04';

test('LICENSE is the Mozilla Public License 2.0 text with no edit', () => {
  const license = read('LICENSE');
  assert.ok(license.startsWith('Mozilla Public License Version 2.0\n'));
  assert.equal(createHash('sha256').update(license).digest('hex'), MPL_2_0_SHA256);
});

test('package.json and the package-lock.json root entry carry the MPL-2.0 license id', () => {
  assert.equal(JSON.parse(read('package.json')).license, 'MPL-2.0');
  assert.equal(JSON.parse(read('package-lock.json')).packages[''].license, 'MPL-2.0');
});

test('server/ keeps its own proprietary license, which says the MPL does not cover it', () => {
  const text = read('server/LICENSE');
  assert.match(text, /All rights reserved/);
  assert.match(text, /does not cover this directory/);
});
