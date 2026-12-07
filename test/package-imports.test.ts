/**
 * The package carries its dependencies inside its bundles, and nothing but the build reads package.json, so a package
 * imported without being declared builds on a machine that happens to have it and fails on a clean install. This holds
 * every package the add-on's code imports to a declaration, or to what the Browser lends it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { builtinModules } from 'node:module';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOST_MODULES } from '../build.js';
import { LENT_SPECIFIERS } from '../build-renderer.js';

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

interface Import {
  name: string;
  /** Written `import type` or `export type`: erased at build, so it needs no package at run time. */
  typeOnly: boolean;
  file: string;
}

/** Every package an import, re-export, dynamic `import()` or `require` names, with the file it is in; a relative path is no package. */
function importedPackages(files: string[]): Import[] {
  const found: Import[] = [];
  const note = (spec: string, file: string, typeOnly: boolean) => {
    if (spec.startsWith('.') || spec.startsWith('/')) return;
    const name = spec.startsWith('node:') ? spec : spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0]!;
    found.push({ name, typeOnly, file: path.relative(repo, file) });
  };
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(/^\s*(?:import|export)(\s+type\b)?[^;'"]*?\bfrom\s*['"]([^'"]+)['"]/gm)) note(m[2]!, file, m[1] !== undefined);
    for (const m of text.matchAll(/^\s*import\s*['"]([^'"]+)['"]/gm)) note(m[1]!, file, false);
    for (const m of text.matchAll(/(?:\bimport\s*\(|\brequire\s*\()\s*['"]([^'"]+)['"]/g)) note(m[1]!, file, false);
  }
  return found;
}

/** The imports that neither `declared` nor `provided` covers, once as `name (first file)`. */
function undeclared(imports: Import[], declared: Record<string, string>, provided: (imp: Import) => boolean): string[] {
  const builtins = new Set(builtinModules);
  const first = new Map<string, string>();
  for (const imp of imports) {
    if (imp.name.startsWith('node:') || builtins.has(imp.name) || imp.name in declared || provided(imp)) continue;
    if (!first.has(imp.name)) first.set(imp.name, imp.file);
  }
  return [...first].map(([name, file]) => `${name} (${file})`);
}

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.name === 'node_modules' || e.name === 'dist') return [];
    return e.isDirectory() ? walk(full) : /\.(ts|tsx)$/.test(e.name) ? [full] : [];
  });
}

const manifest = JSON.parse(readFileSync(path.join(repo, 'package.json'), 'utf8')) as { dependencies: Record<string, string> };

/** What `build.ts` bundles into main.mjs: the entry and the folders it reaches. */
const mainSide = [path.join(repo, 'main.ts'), path.join(repo, 'host-lib.ts'), path.join(repo, 'host-types.ts'), ...walk(path.join(repo, 'main')), ...walk(path.join(repo, 'act'))];
/** What `build-renderer.ts` bundles into renderer.js. */
const windowSide = walk(path.join(repo, 'renderer'));

/** Electron is outside the bundle because the Browser's own is the one that runs; the Browser's types are erased. */
const providedToMain = (imp: Import) => imp.name === 'electron' || (HOST_MODULES as readonly string[]).includes(imp.name) || (imp.typeOnly && imp.name.startsWith('@host/'));
/** The window's React, MUI and phonux are the Browser's, read at load, and its declarations are erased. */
const providedToWindow = (imp: Import) => LENT_SPECIFIERS.test(imp.name) || (imp.typeOnly && imp.name.startsWith('@host-renderer/'));

test('every package the add-on\'s code imports is declared in package.json dependencies, or lent by the Browser, or a Node module', () => {
  const main = importedPackages(mainSide);
  const window = importedPackages(windowSide);
  assert.deepEqual(undeclared(main, manifest.dependencies, providedToMain), [], 'main side');
  assert.deepEqual(undeclared(window, manifest.dependencies, providedToWindow), [], 'window side');
  // A scan that read no imports would find nothing undeclared, so it must be seen reading both sides and both kinds.
  const seen = (imports: Import[], name: string) => imports.some((i) => i.name === name);
  for (const name of ['ai', '@ai-sdk/openai', 'unpdf', 'oauth4webapi', 'tldts']) assert.ok(seen(main, name), `the scan sees the main side import ${name}`);
  for (const name of ['react', '@mui/material', 'tiamat-renderer-host']) assert.ok(seen(window, name), `the scan sees the window's import of ${name}`);
  assert.ok(main.some((i) => i.typeOnly && i.name.startsWith('@host/')), 'the scan sees the Browser types the main side names');
  for (const name of ['ai', '@ai-sdk/openai', 'unpdf', 'oauth4webapi', 'tldts']) assert.ok(name in manifest.dependencies, `${name} is a dependency, since it is bundled`);
});

test('the Browser\'s types are only ever imported as types, since a value import of one would reach for a module the build cannot find', () => {
  const value = importedPackages([...mainSide, ...windowSide]).filter((i) => !i.typeOnly && /^@host(-renderer)?\//.test(i.name));
  assert.deepEqual(value, []);
});

test('an import with no declaration anywhere is reported, and each kind of import is read (negative control)', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'package-imports-'));
  try {
    const file = path.join(dir, 'planted.ts');
    writeFileSync(file, "import a from 'left-pad';\nexport { b } from '@scope/pkg/sub';\nimport 'side-effect';\nconst c = await import('dynamic-one');\nconst d = require('required-one');\nimport {\n  e,\n} from 'multi-line';\nimport { f } from './local.js';\nimport g from 'node:fs';\nimport h from 'path';\nimport type { T } from '@host/types';\n// import i from 'in-a-comment';\n");
    const planted = importedPackages([file]);
    assert.deepEqual([...new Set(planted.map((i) => i.name))].sort(), ['@host/types', '@scope/pkg', 'dynamic-one', 'left-pad', 'multi-line', 'node:fs', 'path', 'required-one', 'side-effect']);
    assert.equal(undeclared(planted, { 'left-pad': '1' }, providedToMain).length, 5, 'all but the declared one, the Node ones and the Browser\'s type; the relative one is no package');
    assert.equal(undeclared(planted, {}, () => true).length, 0, 'what the Browser lends is accepted');
    assert.deepEqual(planted.filter((i) => i.typeOnly).map((i) => i.name), ['@host/types'], 'only the type import is read as erased');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
