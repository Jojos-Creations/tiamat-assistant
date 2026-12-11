/** The manifest's `hosts` is the list the install screen shows, so it must name every host the add-on's code contacts. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(path.join(root, 'manifest.json'), 'utf8')) as { hosts: string[] };

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sources(path.join(dir, e.name)) : /\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts') ? [path.join(dir, e.name)] : []));
}

/** Comments are dropped first: a doc link or an example address in prose is not a host the code contacts. */
function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/(\s)\/\/\s.*$/gm, '$1');
}

/** Each `host` or `host:port` named by an `http(s)://` string literal; a host built from a variable (`https://${x}`) is not a literal. */
export function literalHosts(text: string): string[] {
  // A bare 127.0.0.1 is the base a sign-in's own one-off listener parses its request against, not a server contacted.
  return [...stripComments(text).matchAll(/['"`]https?:\/\/([A-Za-z0-9.-]+(?::\d+)?)[/'"`?#]/g)].map((m) => m[1]!).filter((h) => h !== '127.0.0.1');
}

test('every host an https or http string literal in act/ and main/ names is in the manifest', () => {
  const found = new Map<string, string>();
  for (const dir of ['act', 'main']) {
    for (const file of sources(path.join(root, dir))) for (const host of literalHosts(readFileSync(file, 'utf8'))) found.set(host, path.relative(root, file));
  }
  assert.ok(found.has('api.anthropic.com') && found.has('accounts.google.com') && found.has('127.0.0.1:11434'), 'the scan finds hosts it is known to hold, so an empty result would not read as a pass');
  const missing = [...found].filter(([host]) => !manifest.hosts.includes(host)).map(([host, file]) => `${host} (${file})`);
  assert.deepEqual(missing, [], 'add each to manifest.json "hosts"');
});

test('the scan reports a host the manifest lacks, and skips a comment and a variable host', () => {
  const found = literalHosts(["const a = 'https://new.example/v1';", '// see https://doc.example/x', "const b = `https://${site}/`;", "/* https://block.example/ */"].join('\n'));
  assert.deepEqual(found, ['new.example']);
  assert.ok(!manifest.hosts.includes('new.example'));
});

test('the manifest lists no host the code never names, so the install screen does not overstate', () => {
  const all = ['act', 'main'].flatMap((d) => sources(path.join(root, d))).map((f) => stripComments(readFileSync(f, 'utf8'))).join('\n') + readFileSync(path.join(root, 'build.ts'), 'utf8');
  const fromAllowance = new Set(['allowance.trytiamat.com']);
  const unused = manifest.hosts.filter((h) => !fromAllowance.has(h) && !all.includes(h));
  assert.deepEqual(unused, []);
});
