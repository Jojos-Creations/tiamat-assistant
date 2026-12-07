/**
 * Leaving the space the Assistant is working in, in the real, production-built app with a stand-in for the model: a press on Home in
 * the space row, and Option/Alt+1, take the window to Home with nothing of the working space left on screen, however many steps the
 * run takes while the person is away.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import electronPath from 'electron';

import { acquireExclusiveDesktopBuildLock } from './support/exclusive-desktop-build.js';
import { markAdsChosen } from './support/ads-chosen.js';

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

let electronProc: ChildProcess | null = null;
let userDataDir: string;
let releaseBuildLock: (() => void) | null = null;
let ws: WebSocket;
let server: Server;
let port: number;
let model: Server;
let modelPort: number;
/** The turns the stand-in model has been told to answer, and how many it has: a turn past the first waits for the test, so each step of the run lands when the test says. */
let allowed = 1;
let served = 0;

let msgId = 0;
function send(method: string, params: Record<string, unknown> = {}): Promise<any> {
  return new Promise((resolve, reject) => {
    const id = ++msgId;
    const handler = (ev: MessageEvent) => {
      const m = JSON.parse(ev.data as string);
      if (m.id !== id) return;
      ws.removeEventListener('message', handler as never);
      resolve(m.result ?? m);
    };
    ws.addEventListener('message', handler as never);
    ws.send(JSON.stringify({ id, method, params }));
    setTimeout(() => reject(new Error(`${method} got no answer in 30 s`)), 30_000).unref();
  });
}
const evaluate = async (expression: string): Promise<any> => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }))?.result?.value;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function key(name: string, code: string, vk: number, modifiers = 0, text?: string): Promise<void> {
  await send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key: name, code, windowsVirtualKeyCode: vk, modifiers, ...(text ? { text } : {}) });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code, windowsVirtualKeyCode: vk, modifiers });
}
async function waitFor<T>(what: string, fn: () => Promise<T | null | undefined | false>, timeoutMs = 20_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const v = await fn().catch(() => null);
    if (v) return v;
    await pause(200);
  }
  throw new Error(`timed out waiting for ${what}`);
}

const ALT = 1;
const ROW = '[data-space-row]';
const ROW_ON_SCREEN = `[...document.querySelectorAll('${ROW}')].find((r) => { const b = r.getBoundingClientRect(); return b.height > 0 && b.top >= 0 && b.bottom <= innerHeight; })`;
const NAME_OF = `((p) => p.querySelector('input') ? p.querySelector('input').value : p.querySelector('[data-space-pill-name]').textContent)`;
const currentName = () => evaluate(`(() => { const p = ${ROW_ON_SCREEN}?.querySelector('[data-space-pill][aria-current="true"]'); return p ? ${NAME_OF}(p) : null; })()`) as Promise<string | null>;
async function pressPill(name: string): Promise<void> {
  const at = await evaluate(`(() => { const row = ${ROW_ON_SCREEN}; const p = row && [...row.querySelectorAll('[data-space-pill]')].find((x) => ${NAME_OF}(x) === ${JSON.stringify(name)}); if (!p) return null; const r = p.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  assert.ok(at, `a pill named ${name} on screen`);
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: type === 'mouseMoved' ? 0 : 1, ...at });
}
const center = (sel: string): Promise<{ x: number; y: number }> => evaluate(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => { const r = x.getBoundingClientRect(); return r.width > 0 && r.bottom > 0 && r.top < innerHeight; }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
async function press(sel: string): Promise<void> {
  const at = await center(sel);
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: type === 'mouseMoved' ? 0 : 1, ...at });
}
const type = (sel: string, text: string) => evaluate(`(() => { const field = [...document.querySelectorAll(${JSON.stringify(sel)})].find((i) => i.offsetHeight > 0); if (!field) return 'NO_FIELD'; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, ${JSON.stringify(text)}); field.dispatchEvent(new Event('input', { bubbles: true })); field.closest('form').requestSubmit(); return 'OK'; })()`);

/** Where each space's cell stands in the window, with its name; the cells are one above the other, so a cell in view is the only one with room in the window. */
const cells = (): Promise<{ id: string; top: number; bottom: number; left: number; right: number }[]> =>
  evaluate(`[...document.querySelectorAll('[data-workspace-cell]')].map((c) => { const r = c.getBoundingClientRect(); return { id: c.getAttribute('data-workspace-id') ?? '', top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right) }; })`);
/** How much of the window each space's panel frames cover, in px of height: the frames in view belong to the space on screen. */
const framesInView = (): Promise<Record<string, number>> =>
  evaluate(`(() => { const out = {}; for (const c of document.querySelectorAll('[data-workspace-cell]')) { const id = c.getAttribute('data-workspace-id'); let n = 0; for (const f of c.querySelectorAll('[data-panel-root]')) { const r = f.getBoundingClientRect(); if (r.height > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth) n += Math.min(r.bottom, innerHeight) - Math.max(r.top, 0); } out[id] = n; } return out; })()`);
const scrolls = (): Promise<unknown> =>
  evaluate(`({ win: [scrollX, scrollY], root: [document.scrollingElement.scrollTop, document.scrollingElement.scrollHeight], inner: [...document.querySelectorAll('*')].filter((e) => e.scrollTop > 0 && e.scrollHeight > e.clientHeight + 1 && e.getBoundingClientRect().width > 300).map((e) => e.tagName + '[' + [...e.attributes].map((a) => a.name).join(' ').slice(0, 60) + ']=' + Math.round(e.scrollTop)).slice(0, 8) })`);

before(async () => {
  releaseBuildLock = await acquireExclusiveDesktopBuildLock(repoRoot);
  execFileSync('npm', ['run', 'build:desktop'], { cwd: repoRoot, stdio: 'pipe' });
  server = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(`<!doctype html><meta charset="utf-8"><title>Flights</title><body style="font-family:system-ui,sans-serif;margin:0"><main style="padding:18px"><h1>Where to next?</h1><input id="q" aria-label="From" style="display:block;width:100%;padding:8px;font-size:16px"><p style="height:900px">Search every route.</p></main>`);
  });
  port = await new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port)));
  model = createServer((req, res) => {
    req.on('data', () => undefined);
    req.on('end', async () => {
      const turn = ++served;
      // Held for the test, but short of the app's limit for one turn.
      const held = Date.now();
      while (turn > allowed && Date.now() - held < 9000) await pause(100);
      const input = { type: 'scroll', value: 'down' };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 'msg_stub', type: 'message', role: 'assistant', model: 'stub', content: [{ type: 'tool_use', id: 'toolu_stub', name: 'propose_action', input }], stop_reason: 'tool_use', usage: { input_tokens: 10, output_tokens: 5 } }));
    });
  });
  modelPort = await new Promise<number>((resolve) => model.listen(0, '127.0.0.1', () => resolve((model.address() as { port: number }).port)));
  userDataDir = mkdtempSync(path.join(tmpdir(), 'sb-home-switch-'));
  markAdsChosen(userDataDir);
  const cdpPort = 9400 + Math.floor(Math.random() * 400);
  electronProc = spawn(electronPath as unknown as string, ['.', `--user-data-dir=${userDataDir}`, `--remote-debugging-port=${cdpPort}`, '--hidden'], { cwd: repoRoot, stdio: 'ignore', env: { ...process.env, ANTHROPIC_API_KEY: 'stub-key', ANTHROPIC_BASE_URL: `http://127.0.0.1:${modelPort}` } });
  const host = await waitFor('the app window', async () => {
    const list = (await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`, { signal: AbortSignal.timeout(2000) })).json()) as any[];
    return list.find((t) => t.type === 'page' && t.url.includes('desktop.html'));
  }, 30_000);
  ws = new WebSocket(host.webSocketDebuggerUrl);
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener('open', () => resolve(), { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  await send('Runtime.enable');
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await waitFor('the space row', () => evaluate(`document.querySelector('${ROW}') !== null`), 30_000);
  // A hidden window draws only when something changes, and a slide waits for its frames.
  await evaluate(`setInterval(() => { document.documentElement.style.opacity = document.documentElement.style.opacity ? '' : '0.9999'; }, 50)`);
  await pause(1500);
});

after(async () => {
  allowed = Infinity;
  if (electronProc && !electronProc.killed) {
    electronProc.kill();
    await new Promise((resolve) => {
      const t = setTimeout(resolve, 3000);
      electronProc!.once('exit', () => { clearTimeout(t); resolve(undefined); });
    });
  }
  server?.close();
  model?.close();
  try { rmSync(userDataDir, { recursive: true, force: true }); } catch { /* best-effort */ }
  releaseBuildLock?.();
});

/** The space whose frames fill the window, and the column's own scroll, which stays at its top: only the cells slide. */
async function assertOnly(id: string, at: string): Promise<void> {
  const frames = await framesInView();
  const shown = Object.entries(frames).filter(([, n]) => n > 0).map(([name]) => name);
  const column = await evaluate(`document.querySelector('[data-workspace-column]').scrollTop`);
  assert.deepEqual(shown, [id], `only ${id} is in the window ${at} (${JSON.stringify(frames)}, column scrolled ${column}, cells ${JSON.stringify(await cells())})`);
  assert.equal(column, 0, `the column is not scrolled ${at}`);
}

test('while the Assistant works in another space, a press on Home or Option/Alt+1 leaves Home alone in the window', async () => {
  await pressPill('New space');
  await waitFor('the new space on screen', async () => /^Space \d+$/.test((await currentName()) ?? ''), 8000);
  const space = (await currentName())!;
  const id = await evaluate(`document.querySelector('[data-workspace-active]').getAttribute('data-workspace-id')`);
  await waitFor('the new space in the window', async () => (await framesInView())[id] > 0, 8000);
  await evaluate(`document.querySelector('[data-workspace-id="${id}"] [aria-label="New view"]').click()`);
  await waitFor('the new page field', () => evaluate(`document.querySelector('[data-compose-form] [data-new-page-field]') !== null`));
  assert.equal(await type('[data-compose-form] [data-new-page-field]', `http://127.0.0.1:${port}/`), 'OK');
  await waitFor('the page', () => evaluate(`document.querySelector('[data-webview-ready="true"]') !== null`));
  await pause(2000);
  await press(`[data-workspace-id="${id}"] [data-give-task]`);
  await waitFor('the Assistant panel', () => evaluate(`document.querySelector('[data-assistant-panel]') !== null`));
  await pause(1500);
  assert.equal(await type('[data-assistant-footer] input', 'Find the cheapest flight'), 'OK');
  await waitFor('the cover over the working space', () => evaluate(`document.querySelector('[data-agent-workspace-cover]') !== null`), 30_000);
  await assertOnly(id, 'with the run working in it (positive control)');

  const steps = () => evaluate(`document.querySelector('[data-workspace-id="${id}"] [data-assistant-steps]')?.textContent ?? ''`) as Promise<string>;
  for (const how of ['the Home pill', 'Option/Alt+1'] as const) {
    if (how === 'the Home pill') await pressPill('Home');
    else await key('1', 'Digit1', 49, ALT);
    await waitFor(`Home named on screen by ${how}`, async () => (await currentName()) === 'Home', 8000);
    await waitFor(`Home in the window after ${how}`, async () => (await framesInView()).main > 0, 8000);
    await pause(1500);
    // The run goes on while its space is away, and shows each step in its own panel.
    const before = await steps();
    allowed += 1;
    await waitFor('the run to take its next step', async () => (await steps()) !== before, 15_000);
    await pause(1500);
    await assertOnly('main', `after ${how}, with the run still working and a step taken in ${space}`);
    await pressPill(space);
    await waitFor(`${space} named on screen`, async () => (await currentName()) === space, 8000);
    await waitFor(`${space} in the window`, async () => (await framesInView())[id] > 0, 15_000);
    await pause(2500);
    await assertOnly(id, `back in ${space}`);
    assert.ok(await evaluate(`document.querySelector('[data-agent-workspace-cover]') !== null`), 'positive control: the run still covers its space when it is back');
  }
});
