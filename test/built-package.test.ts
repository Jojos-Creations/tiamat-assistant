/**
 * The built `main.mjs` is what the Browser imports, so this loads that file, not the sources: from a folder of its own
 * whose `electron` is a stand-in (the real one is the Browser's) and whose host modules come from a stand-in `require`,
 * then registers it against a stand-in context from test/hostFixture.ts and reads what it asked the Browser for.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildAssistantAddon } from '../build.js';
import { MAIN_BUNDLE } from '../host/main-bundle.js';
import type { Addon, LentContext } from '../host-types.js';
import { lentLibrary, memorySettings } from './hostFixture.js';

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRequire = createRequire(path.join(repo, 'package.json'));

/** An ES module exporting each name `bundle` imports from `electron`, every one a value that can be called, constructed and read. */
function electronStandIn(bundle: string): string {
  const names = new Set<string>();
  for (const m of bundle.matchAll(/import\s*(?:(\w+)\s*,?\s*)?(?:\{([^}]*)\})?\s*from\s*["']electron["']/g)) {
    for (const part of (m[2] ?? '').split(',')) {
      const name = part.trim().split(/\s+as\s+/)[0]!.trim();
      if (name) names.add(name);
    }
  }
  const lines = [...names].map((n) => (n === 'app' ? `export const app = { getPath: () => process.env.BUILT_PACKAGE_USER_DATA, getVersion: () => '0.0.0', isPackaged: true, on: () => {}, whenReady: () => Promise.resolve() };` : `export const ${n} = stand;`));
  return `const stand = new Proxy(function () {}, { get: (_t, key) => (key === Symbol.toPrimitive ? () => '' : key === 'then' || typeof key === 'symbol' ? undefined : key === 'toString' || key === 'valueOf' ? () => '' : stand), apply: () => stand, construct: () => stand });\n${lines.join('\n')}\nexport default stand;\n`;
}

test('the built main.mjs loads outside the Browser and registers its channels and hooks through the context it is given', async () => {
  const out = mkdtempSync(path.join(tmpdir(), 'built-package-'));
  const channels: string[] = [];
  const hooks: string[] = [];
  const calls: string[] = [];
  try {
    await buildAssistantAddon({ outDir: out });
    const text = readFileSync(path.join(out, MAIN_BUNDLE), 'utf8');
    assert.match(text, /from "electron"/, 'positive control: the bundle leaves electron outside, so the stand-in is what it loads');
    mkdirSync(path.join(out, 'node_modules', 'electron'), { recursive: true });
    writeFileSync(path.join(out, 'node_modules', 'electron', 'package.json'), JSON.stringify({ name: 'electron', type: 'module', main: 'index.js' }));
    writeFileSync(path.join(out, 'node_modules', 'electron', 'index.js'), electronStandIn(text));
    (globalThis as { __tiamatHostRequire?: unknown }).__tiamatHostRequire = (name: string) => {
      if (name === 'jsdom') return repoRequire('jsdom');
      if (name === '@mozilla/readability') return { Readability: class {} };
      throw new Error(`the Browser lends no ${name}`);
    };
    const mod = (await import(pathToFileURL(path.join(out, MAIN_BUNDLE)).href)) as { default: Addon<LentContext> };
    assert.equal(mod.default.id, 'assistant');
    assert.equal(typeof mod.default.register, 'function');

    const userData = mkdtempSync(path.join(tmpdir(), 'built-package-data-'));
    process.env.BUILT_PACKAGE_USER_DATA = userData;
    const noted = (name: string) => (...args: unknown[]) => void calls.push(`${name}:${typeof args[0] === 'object' && args[0] ? (args[0] as { partition?: string }).partition ?? '' : String(args[0] ?? '')}`);
    const store = new Proxy({}, { get: (_t, key) => (key === 'then' || typeof key === 'symbol' ? undefined : () => undefined) });
    const ctx = {
      id: 'assistant',
      userData,
      secure: { available: () => false, encrypt: () => Buffer.alloc(0), decrypt: () => '' },
      settings: memorySettings(),
      lib: lentLibrary(),
      host: { handle: (c: string) => void channels.push(c), on: (c: string) => void channels.push(c), removeHandler: () => {} },
      ipcMain: { handle: (c: string) => void channels.push(`ipcMain:${c}`), on: (c: string) => void channels.push(`ipcMain:${c}`), removeHandler: () => {} },
      getMainWindow: () => null,
      playbackStore: store,
      gestureTracker: store,
      terms: store,
      blocklist: { check: async () => null, adultListAvailable: () => false },
      loadContentBlocker: async () => undefined,
      registerRemovalHook: (_id: string, what: string) => void hooks.push(what),
      registerDrivenPageCheck: noted('drivenPageCheck'),
      registerDevEntry: (entry: { flag: string }) => void calls.push(`devEntry:${entry.flag}`),
      registerStartupTask: noted('startupTask'),
      registerAccountLink: noted('accountLink'),
      registerWebviewPartition: noted('webviewPartition'),
    } as unknown as LentContext;
    try {
      await mod.default.register(ctx);
    } finally {
      delete process.env.BUILT_PACKAGE_USER_DATA;
      rmSync(userData, { recursive: true, force: true });
    }

    assert.deepEqual(hooks, ['saved runs and recordings', 'AI keys', 'sign-in and device key', 'guarded sites', 'settings'], 'removal hooks come first, in order');
    assert.ok(channels.length > 20, `the add-on opened its channels (${channels.length})`);
    for (const channel of ['act:start', 'act:cancel', 'act:pause-answer', 'allowance:status', 'allowance:buy', 'keys:list', 'local-ai:find', 'byok:status', 'model:get', 'consent:set']) assert.ok(channels.includes(channel), `${channel} is opened`);
    assert.ok(channels.some((c) => c.startsWith('allowance:')), 'the allowance channels are opened');
    assert.ok(calls.includes('devEntry:--act'), 'the --act entry is offered');
    for (const seam of ['drivenPageCheck', 'startupTask', 'accountLink', 'webviewPartition']) assert.ok(calls.some((c) => c.startsWith(`${seam}:`)), `${seam} is registered`);
    assert.equal(calls.filter((c) => c.startsWith('drivenPageCheck:')).length, 1, 'one driven-page check, registered through the context and not through a copy of the Browser\'s registry');
    assert.ok(calls.includes('webviewPartition:assistant-run'), 'the run partition is registered');
    assert.equal(new Set(channels).size, channels.length, 'no channel is opened twice');
  } finally {
    delete (globalThis as { __tiamatHostRequire?: unknown }).__tiamatHostRequire;
    rmSync(out, { recursive: true, force: true });
  }
});
