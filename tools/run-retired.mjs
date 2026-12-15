#!/usr/bin/env node
/**
 * Runs the retired page-reading tests (group A of docs/test-coverage.md) against a Browser checkout pinned in
 * tools/browser-pin.txt, and checks the count against tools/retired-baseline.json:
 *   tools/headless.sh node tools/run-retired.mjs --browser <Browser checkout at the pinned commit> [--update-baseline] [test files]
 * The tests are byte-identical to the Browser's old ones (but one probe, see test/retired/README.md), so they are not
 * edited; the stage this builds is the layout they were written for: the Browser (its `electron/` and `src/` are what
 * the probes lend the add-on, built by its `tsconfig.electron.json`), this repository at `addons/assistant/`, the tests
 * and fixtures at `test/`, and `tools/act-bench/`. The Browser checkout needs its dependencies installed
 * (`npm ci --ignore-scripts`). The stage lives outside the repository.
 */
import { spawn, execFileSync } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const baselineFile = path.join(root, 'tools', 'retired-baseline.json');
const argv = process.argv.slice(2);
const update = argv.includes('--update-baseline');
const flagValue = (name) => {
  const i = argv.indexOf(name);
  return i === -1 ? undefined : argv[i + 1];
};
// Absolute, because the compile below runs in the stage, where a relative path would name nothing.
const browserArg = flagValue('--browser') ?? process.env.TIAMAT_BROWSER_DIR;
const browser = browserArg ? path.resolve(browserArg) : undefined;
const valueIndexes = new Set(['--browser'].map((f) => argv.indexOf(f) + 1).filter((i) => i > 0));
const only = argv.filter((a, i) => !a.startsWith('--') && !valueIndexes.has(i));
const fail = (message) => {
  console.error(`run-retired: ${message}`);
  process.exit(1);
};

if (!browser) fail('no Browser checkout given: pass --browser <dir> or set TIAMAT_BROWSER_DIR');
if (process.platform === 'linux' && !process.env.DISPLAY) fail('no display: run it under tools/headless.sh, because the tests open Electron windows');
if (!existsSync(path.join(browser, 'node_modules'))) fail('the Browser checkout has no node_modules: run `npm ci --ignore-scripts` in it');
if (!existsSync(path.join(root, 'node_modules', 'electron', 'dist'))) fail('the Electron binary is not installed: run `node node_modules/electron/install.js`');

const pin = readFileSync(path.join(root, 'tools', 'browser-pin.txt'), 'utf8').trim();
if (!/^[0-9a-f]{40}$/.test(pin)) fail('tools/browser-pin.txt does not hold a full commit sha');
const head = execFileSync('git', ['-C', browser, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
if (head !== pin) fail(`the Browser checkout is at ${head}, not at the pinned ${pin}`);

const retired = path.join(root, 'test', 'retired');
const groupA = (f) => /^(act-.+|consent-banners)\.test\.ts$/.test(f);
const wanted = only.length ? only.map((f) => path.basename(f)) : readdirSync(path.join(retired, 'test')).filter(groupA).sort();
if (wanted.length === 0) fail('no retired test files found, so nothing ran');

const stage = mkdtempSync(path.join(tmpdir(), 'retired-stage-'));
const cleanup = () => rmSync(stage, { recursive: true, force: true });
if (!argv.includes('--keep')) process.on('exit', cleanup);
else console.log(`run-retired: stage kept at ${stage}`);

// The Browser's own files first, so the add-on and the tests overlay them where the old layout put them. vendor/ (but for
// the uBlock Origin the consent probe loads) and the mobile and plan trees are large and nothing else here reads them.
const skipBrowser = ['vendor/device-specs/', 'plans/', 'mobile/', 'ios/', 'chromium/', 'docs/', 'build/', '.claude/', '.githooks/', '.github/'];
const browserFiles = execFileSync('git', ['-C', browser, 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0').filter(Boolean);
for (const f of browserFiles) {
  if (skipBrowser.some((d) => f.startsWith(d)) || f.startsWith('addons/assistant/')) continue;
  if (f.startsWith('vendor/') && !f.startsWith('vendor/ublock-origin/')) continue;
  cpSync(path.join(browser, f), path.join(stage, f));
}

// The tests import `../addons/assistant/...` and the probes load `dist-electron/addons/assistant/...`, so this repository
// goes where the Browser used to hold it.
const tracked = execFileSync('git', ['-C', root, 'ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
for (const f of tracked) {
  if (f.startsWith('test/') || f.startsWith('server/') || f.startsWith('.github/') || f.startsWith('docs/') || f.startsWith('tools/')) continue;
  cpSync(path.join(root, f), path.join(stage, 'addons', 'assistant', f));
}
cpSync(path.join(root, 'tools', 'act-bench'), path.join(stage, 'tools', 'act-bench'), { recursive: true });
cpSync(path.join(retired, 'test'), path.join(stage, 'test'), { recursive: true });
cpSync(path.join(retired, 'tools'), path.join(stage, 'tools'), { recursive: true });

// One node_modules for both, as the add-on had when it lived in the Browser: this repository's packages first (the
// add-on's own dependencies and Electron with its binary), then whatever only the Browser installed. The two package
// files declare the same versions of what they share.
const forest = path.join(stage, 'node_modules');
mkdirSync(forest);
const link = (from, into) => {
  for (const name of readdirSync(from)) {
    const target = path.join(into, name);
    if (name.startsWith('@') && lstatSync(path.join(from, name)).isDirectory()) {
      mkdirSync(target, { recursive: true });
      link(path.join(from, name), target);
    } else if (!existsSync(target)) symlinkSync(path.join(from, name), target);
  }
};
link(path.join(root, 'node_modules'), forest);
link(path.join(browser, 'node_modules'), forest);
writeFileSync(path.join(stage, 'package.json'), '{ "private": true, "type": "module" }\n');

// The Browser's compiler options and files, plus the add-on's, whose host declarations stand in for the Browser's modules.
const electronConfig = JSON.parse(readFileSync(path.join(browser, 'tsconfig.electron.json'), 'utf8'));
electronConfig.include.push('addons/assistant/main.ts', 'addons/assistant/main/**/*.ts', 'addons/assistant/act/**/*.ts', 'addons/assistant/host/*.d.ts');
writeFileSync(path.join(stage, 'tsconfig.electron.json'), `${JSON.stringify(electronConfig, null, 2)}\n`);
const ownConfig = JSON.parse(readFileSync(path.join(root, 'tsconfig.json'), 'utf8'));
writeFileSync(path.join(stage, 'test', 'tsconfig.json'), `${JSON.stringify({ compilerOptions: ownConfig.compilerOptions }, null, 2)}\n`);

// The injection bench lends the add-on the Browser's own helpers from a build of the Browser alone, and takes its place
// from the environment because the test that starts it does not name one.
const hostBuild = path.join(stage, '.host-build');
try {
  execFileSync(path.join(root, 'node_modules', '.bin', 'tsc'), ['-p', path.join(browser, 'tsconfig.electron.json'), '--outDir', hostBuild], { cwd: stage, stdio: 'pipe' });
} catch (e) {
  fail(`the Browser does not compile at the pin:\n${e.stdout}`);
}

const missing = wanted.filter((f) => !existsSync(path.join(stage, 'test', f)));
if (missing.length) fail(`not in test/retired/test: ${missing.join(', ')}`);

const args = [
  '--test', '--test-timeout=900000',
  `--test-concurrency=${process.env.RETIRED_CONCURRENCY ?? '2'}`,
  '--import', path.join(root, 'tools', 'test-exit-guard.mjs'), '--import', path.join(root, 'tools', 'test-assert-guard.mjs'),
  '--test-reporter=spec', '--test-reporter-destination=stdout',
  '--test-reporter=' + path.join(root, 'tools', 'test-count-reporter.mjs'), '--test-reporter-destination=stdout',
  ...wanted.map((f) => `test/${f}`),
];

let output = '';
const child = spawn(path.join(root, 'node_modules', '.bin', 'tsx'), args, {
  cwd: stage,
  stdio: ['ignore', 'pipe', 'inherit'],
  env: { ...process.env, ELECTRON_DISABLE_SANDBOX: '1', TIAMAT_HOST_BUILD: hostBuild, ACT_BENCH_ADDON_DIR: 'addons/assistant', TSX_TSCONFIG_PATH: path.join(stage, 'test', 'tsconfig.json') },
});
child.stdout.on('data', (d) => {
  output += d;
  process.stdout.write(d);
});
child.on('exit', (code, signal) => {
  if (code !== 0) fail(`the test run failed (exit ${code ?? signal})`);
  const reported = /test-count: all (\d+) tests in (\d+) files reported/.exec(output);
  if (!reported) fail('the count reporter did not say every test was reported, so the run proves nothing');
  const got = { tests: Number(reported[1]), files: Number(reported[2]) };
  if (got.tests === 0) fail('the run reported zero tests');
  if (only.length) return;
  if (update) {
    writeFileSync(baselineFile, `${JSON.stringify(got, null, 2)}\n`);
    console.log(`run-retired: baseline set to ${got.tests} tests in ${got.files} files`);
    return;
  }
  const want = JSON.parse(readFileSync(baselineFile, 'utf8'));
  if (got.tests !== want.tests || got.files !== want.files) fail(`expected ${want.tests} tests in ${want.files} files, the run reported ${got.tests} in ${got.files}`);
  console.log(`run-retired: ${got.tests} tests in ${got.files} files, as the baseline says`);
});
