/**
 * This repository builds and tests with no Browser checkout beside it. A relative import that leaves the repository, or
 * a path that names the Browser's checkout, would stop that from working on a machine or CI runner that has only this
 * repo, and a Browser module bundled into the package would be a second copy the Browser never reads. The only files
 * that name the Browser's types are `host-types.ts` and the vendored declarations under host/.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildAssistantAddon } from '../build.js';
import { MAIN_BUNDLE } from '../host/main-bundle.js';

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE = /\.(ts|tsx|mjs|cjs|js)$/;
const CONFIG = /\.(json|ya?ml)$/;
const SKIPPED_DIRS = new Set(['node_modules', 'dist', '.git', '.scratch']);
const SKIPPED_FILES = new Set(['package-lock.json']);

function walk(dir: string, pattern: RegExp): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (SKIPPED_DIRS.has(entry.name) || SKIPPED_FILES.has(entry.name)) return [];
    return entry.isDirectory() ? walk(full, pattern) : pattern.test(entry.name) ? [full] : [];
  });
}

/** Every relative module specifier of `text`: static, type-only, re-export, side-effect, dynamic and `require`, on one line or several. */
function relativeSpecifiers(text: string): string[] {
  const spec = String.raw`['"](\.{1,2}\/[^'"]*)['"]`;
  const patterns = [new RegExp(String.raw`\bfrom\s*${spec}`, 'g'), new RegExp(String.raw`\bimport\s*\(\s*${spec}`, 'g'), new RegExp(String.raw`\bimport\s+${spec}`, 'g'), new RegExp(String.raw`\brequire\s*\(\s*${spec}`, 'g')];
  return patterns.flatMap((p) => [...text.matchAll(p)].map((m) => m[1]!));
}

/** `file -> specifier` for each relative import under `root` that resolves outside it. */
function escapes(root: string, files = walk(root, SOURCE)): string[] {
  return files.flatMap((file) =>
    relativeSpecifiers(readFileSync(file, 'utf8'))
      .filter((s) => !path.resolve(path.dirname(file), s).startsWith(root + path.sep))
      .map((s) => `${path.relative(root, file)} -> ${s}`),
  );
}

/** Text with comments removed, so a sentence naming a repository is not read as a path to it. */
const withoutComments = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1');

/** A path to the Browser's checkout: the name beside a path separator or after `'..',`. The name alone is also an OAuth client id, which is not a path. */
const BROWSER = ['tiamat', 'browser'].join('-');
const BROWSER_PATH = new RegExp(String.raw`[/\\]${BROWSER}\b|\b${BROWSER}[/\\]|\.\.['"\x60]\s*,\s*['"\x60]${BROWSER}`);

/** Files whose code or configuration (not a comment) names a path to the Browser's checkout. */
function namesBrowser(root: string): string[] {
  return [...walk(root, SOURCE), ...walk(root, CONFIG)].filter((f) => BROWSER_PATH.test(CONFIG.test(f) ? readFileSync(f, 'utf8') : withoutComments(readFileSync(f, 'utf8')))).map((f) => path.relative(root, f));
}

/** Paths a config file points at (`extends`, `include`, `paths`, a workflow's `working-directory`) that resolve outside `root`. */
function configEscapes(root: string): string[] {
  return walk(root, /\.json$/).flatMap((file) => {
    const strings = [...readFileSync(file, 'utf8').matchAll(/"(\.\.\/[^"]*)"/g)].map((m) => m[1]!);
    return strings.filter((s) => !path.resolve(path.dirname(file), s).startsWith(root + path.sep)).map((s) => `${path.relative(root, file)} -> ${s}`);
  });
}

test('no file of this repository imports outside it, so it builds with nothing beside it', () => {
  const files = walk(repo, SOURCE);
  assert.ok(files.length > 380, `the scan found only ${files.length} files`);
  for (const f of ['main.ts', 'build.ts', 'host-lib.ts', 'act/site-boundary.ts', 'main/electron/act-live-deps.ts', 'renderer/assistant/register.tsx', 'server/allowance/src/worker.ts', 'test/site-guard.test.ts', 'tools/run-tests.mjs', 'host/package.ts']) {
    assert.ok(files.includes(path.join(repo, f)), `${f} is scanned`);
  }
  assert.deepEqual(escapes(repo, files), []);
  assert.deepEqual(configEscapes(repo), []);
});

test('nothing in the code or configuration names the Browser\'s checkout', () => {
  assert.deepEqual(namesBrowser(repo), []);
});

/** The two tests that read the vendored declarations, so they spell the prefixes the rule below looks for. */
const TESTS_OF_THE_NAMES = [path.join('test', 'self-contained.test.ts'), path.join('test', 'vendored-host.test.ts')];

test('only host-types.ts and the vendored declarations name the Browser\'s types', () => {
  const named = walk(repo, SOURCE)
    .filter((f) => !f.startsWith(path.join(repo, 'host') + path.sep) && !f.startsWith(path.join(repo, 'tools') + path.sep) && !TESTS_OF_THE_NAMES.includes(path.relative(repo, f)))
    .filter((f) => /['"]@host(-renderer)?\//.test(readFileSync(f, 'utf8')))
    .map((f) => path.relative(repo, f));
  assert.deepEqual(named, ['host-types.ts']);
});

test('a planted escape is found in each form and an ordinary import is not (positive control)', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'self-contained-'));
  try {
    mkdirSync(path.join(root, 'act'), { recursive: true });
    const q = (spec: string): string => `'${spec}'`;
    const cases: Record<string, string> = {
      static: `import { x } from ${q('../../elsewhere/web-url.js')};`,
      typeOnly: `import type { X } from ${q('../../elsewhere/lent.js')};`,
      reExport: `export { x } from ${q('../../src/site-name.js')};`,
      starReExport: `export * from ${q('../../src/site-name.js')};`,
      sideEffect: `import ${q('../../src/web-url.js')};`,
      dynamic: `const m = await import(${q('../../electron/gpc.js')});`,
      require: `const m = require(${q('../../electron/gpc.js')});`,
      multiline: `import {\n  a,\n  b,\n} from ${q('../../src/web-url.js')};`,
      typeofImport: `type T = typeof import(${q('../../electron/addons/package.js')});`,
    };
    for (const [name, text] of Object.entries(cases)) writeFileSync(path.join(root, 'act', `${name}.ts`), text);
    writeFileSync(path.join(root, 'act', 'clean.ts'), `import { x } from ${q('./local.js')};\nimport { y } from ${q('../host-lib.js')};\nimport z from ${q('react')};\nconst url = new URL(${q('../elsewhere.js')}, ${q('file:///a/b')});`);
    const found = escapes(root).map((e) => e.split(' -> ')[0]!).sort();
    assert.deepEqual(found, Object.keys(cases).map((n) => path.join('act', `${n}.ts`)).sort(), 'every planted import is found and the clean file is not');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a planted path to the Browser is found in code, in configuration and in a build step, and a comment or a client id naming it is not', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'names-browser-'));
  try {
    mkdirSync(path.join(root, 'tools'), { recursive: true });
    const name = BROWSER;
    writeFileSync(path.join(root, 'tools', 'a.mjs'), `const dir = path.join(here, '..', '${name}', 'electron');`);
    writeFileSync(path.join(root, 'tools', 'b.ts'), `const dir = \`../${name}/src\`;`);
    writeFileSync(path.join(root, 'tsconfig.json'), `{ "include": ["../${name}/src/**/*.ts"], "extends": "../base.json" }`);
    writeFileSync(path.join(root, 'ci.yml'), `repository: Jojos-Creations/${name}`);
    writeFileSync(path.join(root, 'tools', 'c.ts'), `// regenerated from ${name}/electron\n/* the ${name}/src folder */\nexport const CLIENT = '${name}';`);
    assert.deepEqual(namesBrowser(root).sort(), ['ci.yml', path.join('tools', 'a.mjs'), path.join('tools', 'b.ts'), 'tsconfig.json']);
    assert.deepEqual(configEscapes(root).map((e) => e.split(' -> ')[0]), ['tsconfig.json', 'tsconfig.json'], 'both paths of a config that leave the repository are found');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('host-types.ts holds types only, so the add-on bundles nothing from the Browser through it', () => {
  const text = readFileSync(path.join(repo, 'host-types.ts'), 'utf8');
  const lines = text.split('\n').filter((l) => /from\s+'@host\//.test(l));
  assert.ok(lines.length > 10, 'positive control: the file names Browser modules');
  for (const l of lines) assert.match(l, /^export type\b/, `${l.trim()} is type-only`);
  assert.ok(!/^import\b/m.test(text.replace(/\/\*[\s\S]*?\*\//g, '')), 'it imports nothing at run time');
});

/** A string only a Browser module holds, so finding it in the package means that module was bundled in (esbuild writes a quote as `"`, so either form counts). */
const BROWSER_MARKERS: Array<[module: string, marker: string]> = [
  ['electron/gpc.ts', 'Sec-GPC'],
  ['electron/device-emulation.ts', 'Emulation.setUserAgentOverride'],
  ['electron/permission-refusals.ts', 'nothing shared'],
  ['electron/recording-setting.ts', 'assistant-recording.json'],
  ['electron/baked-release-file.ts', 'tiamatRelease'],
  ['electron/sealed-secrets.ts', 'stored file was unreadable'],
  ['electron/atomic-write.ts', 'renameSync'],
  ['electron/app-navigation.ts', 'APP_MOVE_MS'],
  ['electron/search-engine.ts', "name: 'SID'"],
  ['src/extract/document.ts', 'this page loads more as you scroll'],
  ['src/new-page-address.ts', 'fastest-levenshtein'],
  ['src/search-engines.ts', 'search.brave.com'],
];

/** The Browser modules whose marker `bundle` holds. */
const bundledBrowserModules = (bundle: string): string[] => BROWSER_MARKERS.filter(([, marker]) => bundle.includes(marker) || bundle.includes(marker.replaceAll("'", '"'))).map(([module]) => module);

test('the built package holds none of the Browser modules it is lent', async () => {
  const out = mkdtempSync(path.join(tmpdir(), 'addon-bundle-'));
  try {
    await buildAssistantAddon({ outDir: out });
    const main = readFileSync(path.join(out, MAIN_BUNDLE), 'utf8');
    const renderer = readFileSync(path.join(out, 'renderer.js'), 'utf8');
    assert.ok(main.includes('act-run-view') && renderer.includes('assistant'), 'positive control: the bundles are the add-on\'s');
    assert.deepEqual(bundledBrowserModules(main), []);
    assert.deepEqual(bundledBrowserModules(renderer), []);
    assert.deepEqual(bundledBrowserModules(`${main}\nconst planted = 'Sec-GPC';`), ['electron/gpc.ts'], 'negative control: a planted marker is found');
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
