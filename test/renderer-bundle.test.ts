/**
 * The window bundle is loaded into the Browser's window, which already holds React, MUI and phonux. A second copy of
 * React in the bundle would give the add-on's components their own hooks dispatcher and break every hook, and a second
 * MUI its own theme, so the bundle must read all of them from what the Browser lends. Nothing fails at build time when
 * a copy slips in, so this reads the built bundle for the copies and for the reads, then runs it against a lent host.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { buildAssistantRenderer, RENDERER_BUNDLE, RENDERER_HOST_GLOBAL } from '../build-renderer.js';

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRequire = createRequire(path.join(repo, 'package.json'));

/** The packages esbuild's per-file `// node_modules/<package>/...` comments say went into a bundle. */
function bundledPackages(text: string): Set<string> {
  return new Set([...text.matchAll(/^\/\/ (?:\S*\/)?node_modules\/((?:@[^/\s]+\/)?[^/\s]+)\//gm)].map((m) => m[1]!));
}

/** What the Browser lends, written out here and not read from the build, so a change to the build's own list cannot excuse itself. */
const lentPackage = (name: string): boolean => ['react', 'react-dom', 'scheduler', 'phonux'].includes(name) || name.startsWith('@mui/') || name.startsWith('@emotion/');

/** The marks of React's own code; the window's one copy is the Browser's. */
const REACT_INSIDE = /__SECRET_INTERNALS|react\.production|react\.transitional\.element|react\.element/;

/** Every specifier the bundle reads from the host through `require`, as written in the bundle. */
const readFromHost = (text: string): string[] => [...text.matchAll(new RegExp(`globalThis\\.${RENDERER_HOST_GLOBAL}\\.require\\(("[^"]+")\\)`, 'g'))].map((m) => JSON.parse(m[1]!) as string);

async function builtBundle(dir: string): Promise<{ file: string; text: string }> {
  const file = path.join(dir, RENDERER_BUNDLE);
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ type: 'module' }));
  await buildAssistantRenderer({ outFile: file });
  return { file, text: readFileSync(file, 'utf8') };
}

test('the packed window bundle holds no copy of React, MUI, phonux or their helpers, and reads each from the Browser\'s host', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'renderer-bundle-'));
  try {
    assert.equal(RENDERER_HOST_GLOBAL, '__tiamatRendererHost', 'the name the Browser\'s window lends its host under');
    const { text } = await builtBundle(dir);
    assert.ok(text.length > 20_000, 'control: the bundle holds the Assistant\'s code');

    const bundled = bundledPackages(text);
    assert.ok(bundled.has('tldts') && bundled.has('tldts-core'), `control: a dependency the add-on carries itself is seen inside the bundle (${[...bundled].join(', ')})`);
    assert.deepEqual([...bundled].filter(lentPackage), [], 'no lent package is inside the bundle');
    assert.doesNotMatch(text, REACT_INSIDE, 'no copy of React is inside the bundle');

    const read = readFromHost(text);
    for (const spec of ['react', 'react/jsx-runtime', 'react-dom', 'phonux']) assert.ok(read.includes(spec), `${spec} is read from the host`);
    assert.ok(read.some((s) => s.startsWith('@mui/material/') || s === '@mui/material'), '@mui/material is read from the host');
    assert.ok(read.some((s) => s.startsWith('@mui/icons-material/')), '@mui/icons-material is read from the host');
    assert.match(text, new RegExp(`module\\.exports = globalThis\\.${RENDERER_HOST_GLOBAL}\\.api;`), 'the Browser\'s window API is the host\'s `api`');
    assert.deepEqual(read.filter((s) => !(lentPackage(s.split('/')[0]!) || s.startsWith('@mui/') || s === 'react/jsx-runtime')), [], 'nothing but lent packages is read from the host');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the checks above see a copy when there is one (negative control): a bundle made without lending holds React and MUI', async () => {
  const result = await build({
    stdin: { contents: "import { createElement } from 'react';\nimport Box from '@mui/material/Box';\nexport default [createElement, Box];\n", resolveDir: repo, loader: 'js' },
    bundle: true, write: false, platform: 'browser', format: 'esm', target: 'es2022', logLevel: 'silent', define: { 'process.env.NODE_ENV': '"production"' },
  });
  const text = result.outputFiles[0]!.text;
  const bundled = bundledPackages(text);
  assert.ok(bundled.has('react') && [...bundled].some((n) => n.startsWith('@mui/')), `the package comments name React and MUI (${[...bundled].join(', ')})`);
  assert.match(text, REACT_INSIDE, 'and the marks of React are in the text');
  assert.deepEqual(readFromHost(text), [], 'and nothing is read from a host');
});

test('the packed window bundle runs against a lent host: it reads only lent packages and registers the Assistant\'s seams through it', async () => {
  await import('./support/jsdom-globals.js');
  const dir = mkdtempSync(path.join(tmpdir(), 'renderer-run-'));
  const asked: string[] = [];
  const host = globalThis as unknown as Record<string, unknown>;
  try {
    const { file } = await builtBundle(dir);
    // What the Browser's window already holds, by the same specifiers; an ES-only package such as phonux is imported where it cannot be required.
    const lent = new Map<string, unknown>();
    for (const spec of new Set(readFromHost(readFileSync(file, 'utf8')))) lent.set(spec, await Promise.resolve().then(() => repoRequire(spec)).catch(() => import(spec)));
    host[RENDERER_HOST_GLOBAL] = {
      api: await import('./support/rendererHost.js'),
      require: (spec: string) => {
        asked.push(spec);
        if (!lent.has(spec)) throw new Error(`the host lends no ${spec}`);
        return lent.get(spec);
      },
    };
    const mod = (await import(pathToFileURL(file).href)) as { default: { id: string; register: (h: { registerSeams: (s: Record<string, unknown[]>) => void }) => void } };
    assert.equal(mod.default.id, 'assistant');
    assert.ok(asked.length > 5, `control: loading the bundle read ${asked.length} packages from the host`);
    const seen: Record<string, Array<{ id?: string }>> = {};
    mod.default.register({ registerSeams: (s) => Object.assign(seen, s) });
    assert.ok(seen.footerButtons!.some((b) => b.id === 'assistant'), 'the footer button');
    assert.ok(seen.runPanels!.some((b) => b.id === 'assistant'), 'the run panel');
    assert.deepEqual(seen.settingsSections!.map((s) => s.id), ['assistant-account', 'assistant'], 'the settings sections');
    assert.ok(Object.keys(seen).length >= 8, `control: many seams are filled (${Object.keys(seen).length})`);
    assert.deepEqual([...new Set(asked)].filter((s) => !(lentPackage(s.split('/')[0]!) || s.startsWith('@mui/') || s === 'react/jsx-runtime')), [], 'only lent packages were asked of the host');
  } finally {
    delete host[RENDERER_HOST_GLOBAL];
    rmSync(dir, { recursive: true, force: true });
  }
});
