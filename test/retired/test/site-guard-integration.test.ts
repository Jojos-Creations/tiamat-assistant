/**
 * The exact-site guard in the real, production-built app: the switch under the task box, the list in Settings and the
 * card that names both hosts, each measured in the light and the dark theme. A measurement that cannot fail proves
 * nothing, so each one is first run on a box made to overflow. SITE_GUARD_EVIDENCE_DIR saves a screenshot of each
 * state in both themes.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import electronPath from 'electron';

import { markAdsChosen } from './support/ads-chosen.js';
import { acquireExclusiveDesktopBuildLock } from './support/exclusive-desktop-build.js';
import { siteOffers, type SiteAsk } from '../addons/assistant/act/site-step.js';
import { readFileSync } from 'node:fs';

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = process.env.SITE_GUARD_EVIDENCE_DIR;
/** Names that only this test's browser resolves, to the page server below. */
const START = 'shop.trailhead-outfitters.test';

let cdpPortValue = 0;
const cdpPortOf = (): number => cdpPortValue;
let electronProc: ChildProcess | null = null;
let userDataDir: string;
let releaseBuildLock: (() => void) | null = null;
let ws: WebSocket;
let mainWs: WebSocket;
let server: Server;
let port: number;
let model: Server;
let modelPort: number;
let releaseModel: (() => void) | null = null;

function connection(socket: () => WebSocket) {
  let id = 0;
  return (method: string, params: Record<string, unknown> = {}): Promise<any> =>
    new Promise((resolve) => {
      const mine = ++id;
      const handler = (ev: MessageEvent) => {
        const m = JSON.parse(ev.data as string);
        if (m.id !== mine) return;
        socket().removeEventListener('message', handler as never);
        resolve(m.result ?? m);
      };
      socket().addEventListener('message', handler as never);
      socket().send(JSON.stringify({ id: mine, method, params }));
    });
}
const send = connection(() => ws);
const sendMain = connection(() => mainWs);
const evaluate = async (expression: string): Promise<any> => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }))?.result?.value;
const inMain = async (expression: string): Promise<any> => (await sendMain('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, includeCommandLineAPI: true }))?.result?.value;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor<T>(what: string, fn: () => Promise<T | null | undefined | false>, timeoutMs = 20_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const v = await fn().catch(() => null);
    if (v) return v;
    await pause(200);
  }
  throw new Error(`timed out waiting for ${what}`);
}
async function socketTo(url: string): Promise<WebSocket> {
  const socket = new WebSocket(url);
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener('open', () => resolve(), { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  return socket;
}

const PAGE = `<!doctype html><meta charset="utf-8"><title>Ridgeline 2 Boots, Size 44</title><body style="font-family:system-ui,sans-serif;margin:0;padding:18px"><h1 style="font-size:22px">Ridgeline 2 Boots</h1><p>Waterproof, size 44.</p></body>`;

before(async () => {
  releaseBuildLock = await acquireExclusiveDesktopBuildLock(repoRoot);
  execFileSync('npm', ['run', 'build:desktop'], { cwd: repoRoot, stdio: 'pipe' });
  server = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(PAGE);
  });
  port = await new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port)));
  // The stand-in model never answers, so the task stays in flight while the cards are raised.
  model = createServer((_req, res) => {
    releaseModel = () => res.end();
  });
  modelPort = await new Promise<number>((resolve) => model.listen(0, '127.0.0.1', () => resolve((model.address() as { port: number }).port)));
  userDataDir = mkdtempSync(path.join(tmpdir(), 'sb-site-guard-'));
  markAdsChosen(userDataDir);
  const cdpPort = (cdpPortValue = 9400 + Math.floor(Math.random() * 400));
  const inspectPort = 9800 + Math.floor(Math.random() * 400);
  electronProc = spawn(
    electronPath as unknown as string,
    ['.', `--user-data-dir=${userDataDir}`, `--remote-debugging-port=${cdpPort}`, `--inspect=${inspectPort}`, `--host-resolver-rules=MAP *.trailhead-outfitters.test 127.0.0.1`, '--hidden'],
    { cwd: repoRoot, stdio: 'ignore', env: { ...process.env, ACT_OVERALL_TIMEOUT_MS: '170000', ANTHROPIC_API_KEY: 'stub-key', ANTHROPIC_BASE_URL: `http://127.0.0.1:${modelPort}` } },
  );
  const host = await waitFor('the app window', async () => {
    const list = (await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json()) as any[];
    return list.find((t) => t.type === 'page' && t.url.includes('desktop.html'));
  }, 30_000);
  ws = await socketTo(host.webSocketDebuggerUrl);
  const inspected = await waitFor('the main process', async () => ((await (await fetch(`http://127.0.0.1:${inspectPort}/json/list`)).json()) as any[])[0]);
  mainWs = await socketTo(inspected.webSocketDebuggerUrl);
  await send('Runtime.enable');
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await send('Emulation.setDeviceMetricsOverride', { width: 0, height: 0, deviceScaleFactor: 2, mobile: false });
  await waitFor('the row', () => evaluate(`document.querySelector('[aria-label="New view"]') !== null`), 30_000);
  await pause(1500);
});

after(async () => {
  releaseModel?.();
  ws?.close();
  mainWs?.close();
  if (electronProc && !electronProc.killed) {
    electronProc.kill();
    await new Promise((resolve) => {
      const t = setTimeout(resolve, 3000);
      electronProc!.once('exit', () => {
        clearTimeout(t);
        resolve(undefined);
      });
    });
  }
  server?.close();
  model?.close();
  try { rmSync(userDataDir, { recursive: true, force: true }); } catch { /* best-effort */ }
  releaseBuildLock?.();
});

const exists = (sel: string): Promise<boolean> => evaluate(`document.querySelector(${JSON.stringify(sel)}) !== null`);
const text = (sel: string): Promise<string | null> => evaluate(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? null`);
const centre = (sel: string): Promise<{ x: number; y: number }> => evaluate(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
const under = (sel: string): Promise<string> => evaluate(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return 'NO_ELEMENT'; const r = e.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return hit === e || e.contains(hit) ? 'itself' : hit?.tagName ?? 'nothing'; })()`);

async function capture(clip?: Record<string, number>): Promise<Buffer> {
  let done = false;
  const taken = send('Page.captureScreenshot', { format: 'png', ...(clip ? { clip } : {}) }).finally(() => (done = true));
  for (let i = 0; !done; i++) {
    await evaluate(`document.documentElement.style.opacity = '${i % 2 ? '' : '0.9999'}'`);
    await pause(100);
  }
  await evaluate(`document.documentElement.style.opacity = ''`);
  return Buffer.from((await taken).data, 'base64');
}
/** The window's own panel, in both themes, when an evidence directory is set. */
async function shot(name: string, selector: string): Promise<void> {
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  for (const mode of ['light', 'dark'] as const) {
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: mode }] });
    await waitFor(`the ${mode} theme`, () => evaluate(`getComputedStyle(document.documentElement).colorScheme === '${mode}'`));
    const clip = await evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: Math.max(0, r.left - 12), y: Math.max(0, r.top - 12), width: r.width + 24, height: r.height + 24, scale: 1 }; })()`);
    writeFileSync(path.join(dir, `${name}-${mode}.png`), await capture(clip));
  }
}

async function pressAt(at: { x: number; y: number }, heldMs = 0): Promise<void> {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', button: 'none', ...at });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...at });
  if (heldMs) await pause(heldMs);
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...at });
}
async function type(sel: string, value: string): Promise<void> {
  const field = `[...document.querySelectorAll(${JSON.stringify(sel)})].find((i) => i.offsetHeight > 0)`;
  // A window under load can miss the first press or drop keys, so the value is read back and the typing repeated.
  for (let attempt = 1; ; attempt++) {
    await waitFor(`${sel} in the window`, () => evaluate(`!!(${field})`));
    await pressAt(await evaluate(`(() => { const r = (${field}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`));
    await evaluate(`(${field}).focus()`);
    for (const key of value) {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key, text: key, unmodifiedText: key });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key });
    }
    if ((await evaluate(`(${field}).value`)) === value) return;
    assert.ok(attempt < 3, `the keys never all reached ${sel}`);
    await evaluate(`(() => { const f = ${field}; f.select(); })()`);
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
  }
}
const enter = async (): Promise<void> => {
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
};


const raised = (ask: object): Promise<unknown> =>
  inMain(`(() => { const { BrowserWindow } = require('electron'); const w = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('desktop.html')); w.webContents.send('addons:event', 'act-pause', ${JSON.stringify({ ...ask, id: `ask-${Math.random().toString(36).slice(2)}` })}); return true; })()`);
const cleared = (): Promise<unknown> => inMain(`(() => { const { BrowserWindow } = require('electron'); const w = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('desktop.html')); w.webContents.send('addons:event', 'act-pause', null); return true; })()`);

type Box = { w: number; h: number; scrollW: number; clientW: number; clipped: number; outside: number };
/** Size, horizontal overflow, text cut off inside its own box, and children outside the box's own edges, for the element at `sel`. */
const measure = (sel: string): Promise<Box> =>
  evaluate(`(() => {
    const e = document.querySelector(${JSON.stringify(sel)});
    if (!e) return null;
    const r = e.getBoundingClientRect();
    const all = [e, ...e.querySelectorAll('*')];
    const clipped = all.filter((n) => n.children.length === 0 && n.textContent.trim() && (n.scrollWidth > n.clientWidth + 1)).length;
    const outside = [...e.querySelectorAll('*')].filter((n) => !n.closest('.MuiTouchRipple-root') && !n.closest('[data-control]') && !(n.tagName === 'INPUT' && getComputedStyle(n).opacity === '0')).filter((n) => { const c = n.getBoundingClientRect(); return c.width > 0 && (c.right > r.right + 1 || c.left < r.left - 1); }).length;
    return { w: r.width, h: r.height, scrollW: e.scrollWidth, clientW: e.clientWidth, clipped, outside };
  })()`);
const fits = (m: Box): boolean => m.w > 120 && m.h > 20 && m.scrollW <= m.clientW + 1 && m.clipped === 0 && m.outside === 0;

async function inBothThemes(name: string, sel: string, check: () => Promise<void>): Promise<void> {
  for (const mode of ['light', 'dark'] as const) {
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: mode }] });
    await waitFor(`the ${mode} theme`, () => evaluate(`getComputedStyle(document.documentElement).colorScheme === '${mode}'`));
    await pause(300);
    // Positive control: the same measurement on the same box made 4000px wide must say it does not fit.
    await evaluate(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.dataset.was = e.style.cssText; e.style.cssText += ';width:4000px;flex:none'; const t = document.createElement('div'); t.dataset.control = ''; t.style.cssText = 'width:9000px;height:10px'; t.textContent = 'x'.repeat(10); e.appendChild(t); })()`);
    const forced = await measure(sel);
    assert.equal(fits(forced!), false, `${name} ${mode}: the measurement flags a box that overflows (${JSON.stringify(forced)})`);
    await evaluate(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.style.cssText = e.dataset.was; e.querySelector('[data-control]')?.remove(); })()`);
    await pause(150);
    // A panel that is still settling (its width animates) is measured once it holds still.
    let m = await measure(sel);
    for (let i = 0; i < 60; i++) {
      await pause(200);
      const again = await measure(sel);
      const steady = again!.w === m!.w && again!.h === m!.h && again!.w > 120;
      m = again;
      if (steady) break;
    }
    if (!fits(m!)) console.log('UNFIT', sel, JSON.stringify(await evaluate(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); const r = e.getBoundingClientRect(); return [...e.querySelectorAll('*')].filter((n) => { const c = n.getBoundingClientRect(); return c.width > 0 && (c.right > r.right + 1 || c.left < r.left - 1); }).map((n) => n.tagName + '.' + n.className + ' ' + Math.round(n.getBoundingClientRect().right - r.right)); })()`)));
    assert.equal(fits(m!), true, `${name} ${mode}: fits its panel (${JSON.stringify(m)})`);
    await check();
    if (dir) {
      mkdirSync(dir, { recursive: true });
      const clip = await evaluate(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: Math.max(0, r.left - 12), y: Math.max(0, r.top - 12), width: r.width + 24, height: r.height + 24, scale: 1 }; })()`);
      writeFileSync(path.join(dir, `${name}-${mode}.png`), await capture(clip));
    }
  }
}
const fileList = (): string[] => {
  const file = path.join(userDataDir, 'guarded-sites.json');
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [];
};
const guardList = (): Promise<string[]> => evaluate(`window.phonuxApp?.addons?.call?.('guarded-sites:list').catch(() => null) ?? null`);

test('the switch under the task box keeps the Assistant on the exact site, saves it per profile, and changes the chip to the full host', async () => {
  await evaluate(`document.querySelector('[aria-label="New view"]').click()`);
  await waitFor('the new page field', () => exists('[data-compose-form] [data-new-page-field]'));
  await pause(1500);
  await type('[data-compose-form] [data-new-page-field]', `http://${START}:${port}/`);
  await enter();
  await waitFor('the page', () => exists('[data-webview-ready="true"]'));
  await pause(2000);
  await evaluate(`document.querySelector('[data-web-panel-footer] [data-give-task]')?.click()`);
  await waitFor('the Assistant panel', () => exists('[data-assistant-panel]'));
  await waitFor('the guard switch', () => exists('[data-site-guard]'));
  assert.equal(await text('[data-site-guard] > div'), START, 'it names the exact host the page is on');
  assert.equal(await evaluate(`document.querySelector('[data-site-guard-switch] input').checked`), false, 'off until the person turns it on');
  assert.deepEqual(await guardList(), [], 'control: the list is empty and the bridge answers');
  assert.match(await text('[data-site-guard]') ?? '', /Turned off, the Assistant may move between parts of trailhead-outfitters\.test so a task can finish\. You can change this in Settings, under the Assistant\./);
  await inBothThemes('guard-1-switch-off', '[data-site-guard]', async () => {});

  await pressAt(await centre('[data-site-guard-switch] input'));
  await waitFor('the switch to be on', () => evaluate(`document.querySelector('[data-site-guard-switch] input').checked`));
  assert.deepEqual(await guardList(), ['trailhead-outfitters.test']);
  assert.deepEqual(fileList(), ['trailhead-outfitters.test'], 'saved in this profile\'s data folder');
  assert.doesNotMatch(await text('[data-site-guard]') ?? '', /Turned off/);
  await inBothThemes('guard-2-switch-on', '[data-site-guard]', async () => {
    assert.equal(await evaluate(`getComputedStyle(document.querySelector('[data-site-guard-switch] .Mui-checked') ?? document.body).backgroundColor !== getComputedStyle(document.querySelector('[data-site-guard-switch]')).backgroundColor`), true, 'the on state is drawn');
  });

  await type('[data-assistant-footer] input', 'Compare these boots with https://other.trailhead-outfitters.test/');
  await waitFor('the chips box', () => exists('[data-named-sites]'));
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('[data-named-site]')].map((c) => c.getAttribute('data-named-site'))`), [START, 'other.trailhead-outfitters.test'], 'with the guard on, each host is its own chip');
  await pressAt(await centre('[data-site-guard-switch] input'));
  await waitFor('the switch to be off', () => evaluate(`!document.querySelector('[data-site-guard-switch] input').checked`));
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('[data-named-site]')].map((c) => c.getAttribute('data-named-site'))`), ['trailhead-outfitters.test'], 'with it off, one chip for the whole domain, as before');
  assert.deepEqual(fileList(), []);
});

test('the guard stop card names both hosts in full and measures to fit, and a plain site card has no host rows', async () => {
  await pressAt(await centre('[data-site-guard-switch] input'));
  await waitFor('the switch to be on', () => evaluate(`document.querySelector('[data-site-guard-switch] input').checked`));
  await inMain(`(() => { const { ipcMain } = require('electron'); globalThis.__answers = []; const real = ipcMain._invokeHandlers.get('addons:call'); ipcMain.removeHandler('addons:call'); ipcMain.handle('addons:call', (e, channel, id, answer) => { if (channel !== 'act:pause-answer') return real(e, channel, id, answer); globalThis.__answers.push([id, answer]); return true; }); return true; })()`);
  await pressAt(await centre('[data-assistant-footer] input'));
  await enter();
  await waitFor('the task to start', async () => !(await exists('[data-named-sites]')), 20_000);
  const guardAsk: SiteAsk = { ask: 'site', kind: 'move', url: 'https://script.google.com/macros/s/AKfycbxBENCH/exec', host: 'script.google.com', site: 'script.google.com', current: 'mail.google.com', guard: { domain: 'google.com', from: 'mail.google.com' }, read: ['mail.google.com'], offers: siteOffers('move') };
  await cleared();
  await raised(guardAsk);
  await waitFor('the guard card', () => exists('[data-assistant-pause]'));
  await pause(900);
  assert.equal(await text('[data-assistant-pause-title]'), 'The Assistant stopped before it moved.');
  assert.equal(await text('[data-assistant-pause-body]'), 'It was on one part of google.com and wanted to open another. google.com is on your guarded list, so it is asking first.');
  assert.equal(await text('[data-assistant-pause-from] span:last-child'), 'mail.google.com');
  assert.equal(await text('[data-assistant-pause-to] span:last-child'), 'script.google.com');
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('[data-assistant-pause] [data-assistant-pause-answers] button:not([data-assistant-pause-stop])')].map((b) => b.textContent)`), ['Open script.google.com once', "I'll finish it myself"]);
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('[data-assistant-pause-to]')).borderColor !== getComputedStyle(document.querySelector('[data-assistant-pause-from]')).borderColor`), true, 'the host it wants to open is marked');
  await inBothThemes('guard-3-stop-card', '[data-assistant-pause]', async () => {
    const [from, to] = await evaluate(`['from', 'to'].map((k) => { const b = document.querySelector('[data-assistant-pause-' + k + ']'); const r = b.getBoundingClientRect(); const s = b.lastElementChild.getBoundingClientRect(); return [r.width, s.right <= r.right + 1 && s.left >= r.left - 1]; })`);
    assert.ok(from[0] > 100 && to[0] > 100 && from[1] && to[1], 'both host rows hold their hosts');
  });
  await pressAt(await centre('[data-assistant-pause-allow]'));
  await waitFor('the answer', async () => ((await inMain(`globalThis.__answers`)) as unknown[]).length === 1);
  assert.equal(((await inMain(`globalThis.__answers`)) as string[][])[0]![1], 'continue', 'open once says continue');
  await cleared();
  await waitFor('the card to go', async () => !(await exists('[data-assistant-pause]')));
  await raised({ ...guardAsk, guard: undefined, host: 'script.google.com', site: 'google.com', current: 'google.com' });
  await waitFor('the plain card', () => exists('[data-assistant-pause]'));
  assert.equal(await exists('[data-assistant-pause-moves]'), false, 'without the guard the card is the one it was');
  assert.equal(await text('[data-assistant-pause-title]'), 'Next stop, script.google.com');
  await cleared();
});

test('Settings lists the guarded sites with Remove and an Add field, measured in both themes, and a bad entry says so', async () => {
  await evaluate(`document.querySelector('[data-tiamat-account]').click()`);
  await waitFor('the Tiamat menu', () => exists('[data-tiamat-settings]'));
  await evaluate(`document.querySelector('[data-tiamat-settings]').click()`);
  await waitFor('the guarded sites', () => exists('[data-guarded-sites]'));
  await evaluate(`document.querySelector('[data-guarded-sites]').scrollIntoView({ block: 'center' })`);
  await pause(500);
  assert.equal(await exists('[data-guarded-site="trailhead-outfitters.test"]'), true, 'the site the switch guarded is listed');
  await type('[data-guarded-input]', 'https://mail.google.com/u/0/');
  await pressAt(await centre('[data-guarded-add]'));
  await waitFor('google.com in the list', () => exists('[data-guarded-site="google.com"]'));
  assert.deepEqual((await guardList()).sort(), ['google.com', 'trailhead-outfitters.test']);
  assert.deepEqual(fileList().sort(), ['google.com', 'trailhead-outfitters.test']);
  assert.equal(await evaluate(`document.querySelector('[data-guarded-input]').value`), '', 'the field is emptied after an add');
  await type('[data-guarded-input]', 'localhost');
  await pressAt(await centre('[data-guarded-add]'));
  await waitFor('the message', () => exists('[data-guarded-message]'));
  assert.equal(await text('[data-guarded-message]'), 'That is not a site the Assistant can guard. Try a name like github.com.');
  assert.equal((await guardList()).length, 2, 'a bad entry changed nothing');
  await inBothThemes('guard-4-settings', '[data-guarded-sites]', async () => {
    const rows = await evaluate(`[...document.querySelectorAll('[data-guarded-site]')].map((li) => { const b = li.querySelector('button').getBoundingClientRect(); const r = li.getBoundingClientRect(); return b.right <= r.right + 1 && b.width > 30 && b.height > 20; })`);
    assert.deepEqual(rows, [true, true], 'each row holds its Remove button');
  });
  await pressAt(await centre('[data-guarded-remove="google.com"]'));
  await waitFor('google.com to go', async () => !(await exists('[data-guarded-site="google.com"]')));
  assert.deepEqual(await guardList(), ['trailhead-outfitters.test']);
  assert.deepEqual(fileList(), ['trailhead-outfitters.test']);
  await pressAt(await centre('[data-guarded-remove="trailhead-outfitters.test"]'));
  await waitFor('the empty list', () => exists('[data-guarded-empty]'));
  assert.deepEqual(fileList(), []);
});

test('a page cannot reach the guarded list: the guest page sees no bridge, and the channels answer only the app window', async () => {
  // The page the task is on is a guest of the window; its own scripts have the page's globals only.
  const guest = (await (await fetch(`http://127.0.0.1:${cdpPortOf()}/json/list`)).json() as any[]).find((t) => t.type === 'webview' || (t.type === 'page' && t.url.includes(START)));
  assert.ok(guest, 'control: the guest page is there to ask');
  const gws = await socketTo(guest.webSocketDebuggerUrl);
  const ask = (expression: string): Promise<any> =>
    new Promise((resolve) => {
      gws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data as string); if (m.id === 1) resolve(m.result?.result?.value); }, { once: true });
      gws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }));
    });
  assert.equal(await ask(`typeof window.phonuxApp`), 'undefined', 'the guest has no bridge');
  assert.equal(await ask(`typeof require`), 'undefined');
  assert.equal(await ask(`typeof document`), 'object', 'control: the same call reaches a live page');
  gws.close();
  const fromElsewhere = await inMain(`(async () => {
    const { ipcMain, webContents } = require('electron');
    const guest = webContents.getAllWebContents().find((c) => c.getType() === 'webview');
    const ev = { sender: guest, senderFrame: guest?.mainFrame };
    const handler = ipcMain._invokeHandlers?.get('addons:call');
    const win = require('electron').BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('desktop.html'));
    const own = await handler?.({ sender: win.webContents, senderFrame: win.webContents.mainFrame }, 'guarded-sites:list');
    const theirs = await Promise.resolve(handler?.(ev, 'guarded-sites:add', 'evil.example')).catch(() => 'refused');
    return handler ? JSON.stringify([String(theirs), Array.isArray(own)]) : 'no handler';
  })()`);
  assert.equal(fromElsewhere, JSON.stringify(['undefined', true]), 'a guest sender gets nothing back, while the app window, asked the same way, is answered');
  assert.deepEqual(fileList(), [], 'and nothing was added');
});

test('removing the Assistant add-on empties the guarded list, in memory and in the profile\'s data folder', async () => {
  await evaluate(`window.phonuxApp.addons.call('guarded-sites:add', 'trailhead-outfitters.test')`);
  assert.deepEqual(await guardList(), ['trailhead-outfitters.test'], 'control: there is a list to clear');
  assert.deepEqual(fileList(), ['trailhead-outfitters.test']);
  await evaluate(`window.phonuxApp.addons.remove('assistant')`);
  assert.deepEqual(fileList(), [], 'the saved list is gone');
  assert.deepEqual(await guardList(), [], 'and so is the one in memory');
});
