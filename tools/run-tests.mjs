#!/usr/bin/env node
/**
 * Runs every `test/*.test.ts` file with the repository's test guards, then checks what the run reported against
 * tools/test-baseline.json. The node runner exits 0 when a file declares fewer tests than it did, or when the glob
 * matches fewer files, so only a count held apart from the run can tell a short run from a complete one.
 * `--update-baseline` rewrites the baseline from this run; commit the result with the change that adds or removes tests.
 */
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const baselineFile = path.join(root, 'tools', 'test-baseline.json');
const update = process.argv.includes('--update-baseline');
const only = process.argv.slice(2).filter((a) => !a.startsWith('--'));

const files = only.length ? only : readdirSync(path.join(root, 'test')).filter((f) => f.endsWith('.test.ts')).sort().map((f) => `test/${f}`);
if (files.length === 0) {
  console.error('run-tests: no test files found, so nothing ran');
  process.exit(1);
}

const args = [
  '--test', '--test-timeout=900000',
  '--import', './tools/test-exit-guard.mjs', '--import', './tools/test-assert-guard.mjs',
  '--test-reporter=spec', '--test-reporter-destination=stdout',
  '--test-reporter=./tools/test-count-reporter.mjs', '--test-reporter-destination=stdout',
  ...files,
];

let output = '';
const child = spawn(path.join(root, 'node_modules/.bin/tsx'), args, { cwd: root, stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, TSX_TSCONFIG_PATH: path.join(root, 'test', 'tsconfig.json') } });
child.stdout.on('data', (d) => {
  output += d;
  process.stdout.write(d);
});
child.on('exit', (code, signal) => {
  if (code !== 0) {
    console.error(`run-tests: the test run failed (exit ${code ?? signal})`);
    process.exit(code ?? 1);
  }
  const reported = /test-count: all (\d+) tests in (\d+) files reported/.exec(output);
  if (!reported) {
    console.error('run-tests: the count reporter did not say every test was reported, so the run proves nothing');
    process.exit(1);
  }
  const got = { tests: Number(reported[1]), files: Number(reported[2]) };
  if (only.length) return;
  if (update) {
    writeFileSync(baselineFile, `${JSON.stringify(got, null, 2)}\n`);
    console.log(`run-tests: baseline set to ${got.tests} tests in ${got.files} files`);
    return;
  }
  const want = JSON.parse(readFileSync(baselineFile, 'utf8'));
  if (got.tests !== want.tests || got.files !== want.files) {
    console.error(`run-tests: expected ${want.tests} tests in ${want.files} files, the run reported ${got.tests} in ${got.files}`);
    process.exit(1);
  }
  console.log(`run-tests: ${got.tests} tests in ${got.files} files, as the baseline says`);
});
