/**
 * `ACT_SCRIPT_INPUT=1` makes the acting loop click, type and press Enter with page script alone, the limit a phone
 * web view works under. Run against the REAL production code in a real (hidden) Electron window, once per mode, so
 * each mode is the other's control: a switch that did nothing would show trusted events in both.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer, type Server } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import electronPath from 'electron';

const execFileAsync = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.join(here, 'fixtures', 'act-script-input');
const repoRoot = path.join(here, '..');
const buildDir = path.join(repoRoot, `.build-act-script-input-${process.pid}`);

type Lines = { click: { any: boolean[]; strict: number }; fill: { value: string; input: string[] }; enter: { url: string } };

let server: Server;
let trusted: Lines;
let scripted: Lines;

function parse(out: string): Lines {
  const line = <T>(key: string): T => {
    const m = out.match(new RegExp(`^${key}:(.*)$`, 'm'));
    assert.ok(m, `no ${key} line in probe output:\n${out}`);
    return JSON.parse(m![1]!) as T;
  };
  return { click: line('CLICK'), fill: line('FILL'), enter: line('ENTER') };
}

before(async () => {
  // Its own output folder, deleted first so a stale build can never stand in for this one.
  execFileSync('rm', ['-rf', buildDir]);
  execFileSync('npx', ['tsc', '-p', 'tsconfig.electron.json', '--outDir', buildDir], { cwd: repoRoot, stdio: 'pipe' });
  assert.ok(existsSync(path.join(buildDir, 'addons', 'assistant', 'main', 'electron', 'script-input.js')), 'the build produced addons/assistant/main/electron/script-input.js');
  server = createServer((req, res) => {
    try {
      const body = readFileSync(path.join(fixturesDir, (req.url ?? '/').split('?')[0]!));
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end('not found');
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const addr = server.address();
  const base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  const run = async (scriptInput: boolean): Promise<Lines> => {
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.ACT_SCRIPT_INPUT;
    if (scriptInput) env.ACT_SCRIPT_INPUT = '1';
    const { stdout } = await execFileAsync(electronPath as unknown as string, [path.join(fixturesDir, 'probe.mjs'), base, buildDir], { cwd: repoRoot, encoding: 'utf8', timeout: 120_000, env });
    return parse(stdout);
  };
  trusted = await run(false);
  scripted = await run(true);
});

after(() => {
  execFileSync('rm', ['-rf', buildDir]);
  server?.closeAllConnections();
  server?.close();
});

test('without the switch a click is OS-trusted input and a trusted-only control accepts it', () => {
  assert.deepEqual(trusted.click, { any: [true, true], strict: 1 });
});

test('with the switch a click still reaches the page, as untrusted input a trusted-only control ignores', () => {
  assert.deepEqual(scripted.click, { any: [false, false], strict: 0 });
});

test('a fill puts the text in the field and fires its input event in both modes', () => {
  for (const [mode, got] of [['trusted', trusted], ['scripted', scripted]] as const) {
    assert.equal(got.fill.value, 'tiamat', mode);
    assert.equal(got.fill.input.at(-1), 'tiamat', mode);
  }
});

test('a fill ending in Enter submits the field\'s form in both modes', () => {
  assert.equal(trusted.enter.url, '/submitted.html?q=coil');
  assert.equal(scripted.enter.url, '/submitted.html?q=coil');
});
