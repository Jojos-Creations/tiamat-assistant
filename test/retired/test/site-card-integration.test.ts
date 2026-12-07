/**
 * The Assistant's site and post cards in the real, production-built app. A stand-in model keeps a task running, and each
 * card is raised the way the main process raises it (the `act-pause` event), so every state is drawn by the real
 * renderer in the real window. Answers are real mouse presses; the main process records what each one sent. The chips
 * box is checked on a real page. SITE_CARD_EVIDENCE_DIR saves a screenshot of each state there, in both themes at
 * twice the pixel density.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import electronPath from 'electron';

import { markAdsChosen } from './support/ads-chosen.js';
import { acquireExclusiveDesktopBuildLock } from './support/exclusive-desktop-build.js';
import { HOLD_MS, postAsk, siteOffers, type SiteAsk } from '../addons/assistant/act/site-step.js';

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = process.env.SITE_CARD_EVIDENCE_DIR;
/** Names that only this test's browser resolves, to the page server below. */
const START = 'trailhead-outfitters.test';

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
const inMain = async (expression: string): Promise<any> => (await sendMain('Runtime.evaluate', { expression, returnByValue: true, includeCommandLineAPI: true }))?.result?.value;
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
  userDataDir = mkdtempSync(path.join(tmpdir(), 'sb-site-card-'));
  markAdsChosen(userDataDir);
  const cdpPort = 9400 + Math.floor(Math.random() * 400);
  const inspectPort = 9800 + Math.floor(Math.random() * 400);
  electronProc = spawn(
    electronPath as unknown as string,
    ['.', `--user-data-dir=${userDataDir}`, `--remote-debugging-port=${cdpPort}`, `--inspect=${inspectPort}`, `--host-resolver-rules=MAP ${START} 127.0.0.1`, '--hidden'],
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
/** A hidden window draws only when something changes, and a card scales in one drawn frame at a time, so this draws a few. */
async function repaint(frames: number): Promise<void> {
  for (let i = 0; i < frames; i++) {
    await evaluate(`document.documentElement.style.opacity = '${i % 2 ? '' : '0.9999'}'`);
    await pause(100);
  }
  await evaluate(`document.documentElement.style.opacity = ''`);
}
/** The middle of `sel` once frames drawn between samples find it still: a card still scaling in takes a press where its button was a moment ago. */
async function steadyCentre(sel: string): Promise<{ x: number; y: number }> {
  let before = '';
  let same = 0;
  return waitFor(`${sel} to stop moving`, async () => {
    await repaint(3);
    const at = await centre(sel);
    // A card scaling about its middle keeps its centre, so its size is part of what must hold still.
    const size = await evaluate(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return r.width.toFixed(2) + 'x' + r.height.toFixed(2); })()`);
    const now = `${at.x.toFixed(2)},${at.y.toFixed(2)},${size}`;
    same = now === before ? same + 1 : 0;
    before = now;
    return same >= 3 ? at : null;
  }, 40_000);
}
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

/** What the main process was told by each press, in order, since the recorder went in. */
const answers = (): Promise<[string, string][]> => inMain(`globalThis.__answers`);
const raised = (ask: object): Promise<unknown> =>
  inMain(`(() => { const { BrowserWindow } = require('electron'); const w = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('desktop.html')); w.webContents.send('addons:event', 'act-pause', ${JSON.stringify({ ...ask, id: `ask-${Math.random().toString(36).slice(2)}` })}); return true; })()`);
const cleared = (): Promise<unknown> => inMain(`(() => { const { BrowserWindow } = require('electron'); const w = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('desktop.html')); w.webContents.send('addons:event', 'act-pause', null); return true; })()`);

const card = '[data-assistant-panel] [data-assistant-pause]';
const site = (o: Partial<SiteAsk> = {}): SiteAsk => ({ ask: 'site', kind: 'move', url: 'https://mail.example.com/u/0/inbox', host: 'mail.example.com', site: 'example.com', current: 'forum.example.net', read: ['forum.example.net'], offers: siteOffers('move'), ...o });
const SHOP = { url: 'https://www.peakgear.co.uk/boots/ridgeline-2-waterproof?size=44&ref=trailhead-compare', host: 'www.peakgear.co.uk', site: 'peakgear.co.uk', current: 'trailhead-outfitters.com', read: ['trailhead-outfitters.com'] };

/** Raises `ask`, waits for its card, and checks the words the card shows. */
async function show(name: string, ask: object, expect: { title: string; body: string; lines: string[]; answers: string[] }): Promise<void> {
  await cleared();
  await waitFor('the last card to go', async () => !(await exists(card)));
  await raised(ask);
  await waitFor(`the ${name} card`, () => exists(card));
  await pause(900);
  assert.equal(await text('[data-assistant-pause-title]'), expect.title, name);
  assert.equal(await text('[data-assistant-pause-body]'), expect.body, name);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('${card} [data-assistant-pause-line]')].map((l) => l.textContent)`), expect.lines, name);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('${card} [data-assistant-pause-answers] button:not([data-assistant-pause-stop])')].map((b) => b.textContent)`), expect.answers, name);
  assert.equal(await evaluate(`document.querySelector('[data-assistant-footer] input').placeholder`), 'Waiting for you', `${name}: the field says who the task waits for`);
  for (const button of ['[data-assistant-pause-allow]', '[data-assistant-pause-mine]', '[data-assistant-pause-stop]']) assert.equal(await under(button), 'itself', `${name}: ${button} takes a press`);
  await shot(`site-card-${name}`, '[data-assistant-panel]');
}

test('the chips box names the page and each site the goal names, and the cards are drawn and answered as the plan says', async () => {
  // A task on a real page: its goal names a second site, so the chips box shows both.
  await evaluate(`document.querySelector('[aria-label="New view"]').click()`);
  await waitFor('the new page field', () => exists('[data-compose-form] [data-new-page-field]'));
  await pause(1500);
  await type('[data-compose-form] [data-new-page-field]', `http://${START}:${port}/`);
  await enter();
  await waitFor('the page', () => exists('[data-webview-ready="true"]'));
  await pause(2000);
  await evaluate(`document.querySelector('[data-web-panel-footer] [data-give-task]')?.click()`);
  await waitFor('the Assistant panel', () => exists('[data-assistant-panel]'));
  await pause(1500);
  await type('[data-assistant-footer] input', 'Compare these boots with summitsupply.com');
  await waitFor('the chips box', () => exists('[data-named-sites]')).catch(async (e) => {
    throw new Error(`${e.message}: ${JSON.stringify(await evaluate(`({ inputs: [...document.querySelectorAll('[data-assistant-footer] input')].map((i) => i.value), box: document.querySelector('[data-run-disclosure]') !== null, panel: document.querySelector('[data-assistant-panel]')?.textContent.slice(0, 300) })`))}`);
  });
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('[data-named-site]')].map((c) => c.textContent)`), [`T${START}`, 'Ssummitsupply.com']);
  assert.equal(await evaluate(`[...document.querySelectorAll('[data-named-site]')].map((c) => c.querySelector('.MuiChip-deleteIcon') !== null).join()`), 'false,true', 'only the named site has a cross');
  assert.equal(await text('[data-named-sites-note]'), 'The first is this page. The second is named in your task. Remove one to have me ask before I go there.');
  await shot('site-card-0-sites-this-task-can-use', '[data-assistant-panel]');
  await enter();
  await waitFor('the task to start', async () => !(await exists('[data-named-sites]')), 20_000);

  await inMain(`(() => { const { ipcMain } = require('electron'); globalThis.__answers = []; ipcMain.removeHandler('addons:call'); ipcMain.handle('addons:call', (_e, channel, id, answer) => { if (channel !== 'act:pause-answer') return undefined; globalThis.__answers.push([id, answer]); return true; }); return true; })()`);
  const ID = /^ask-/;

  await show('1-next-stop-signed-in', site({ signedIn: true }), {
    title: 'Next stop, mail.example.com',
    body: 'I stopped before leaving forum.example.net. A page can ask me to go places you did not mean, so I check with you first.',
    lines: ['You are signed in there. I will see what you see.', 'This task has read forum.example.net. What it read could go with me.'],
    answers: ['Go to mail.example.com', "I'll finish it myself"],
  });
  assert.equal(await text('[data-assistant-pause-address] b'), 'example.com', 'only the registrable name is bold');
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('${card} [data-assistant-pause-line]')).color !== getComputedStyle(document.querySelector('${card} [data-assistant-pause-body]')).color`), true, 'the signed in line is in the warning colour');

  // A low-risk yes is one press once the card has been up for its moment.
  await pressAt(await centre('[data-assistant-pause-allow]'));
  await waitFor('the card to go', async () => !(await exists(card)));
  const first = await answers();
  assert.equal(first.length, 1);
  assert.match(first[0]![0], ID);
  assert.equal(first[0]![1], 'continue', 'one press said yes, and the main process was told');

  await show('2-redirect-signed-out', site({ kind: 'redirect', ...SHOP, offers: siteOffers('redirect', true, true) }), {
    title: 'Next stop, www.peakgear.co.uk',
    body: 'I stopped. trailhead-outfitters.com sent me on to another site, and it is not a site you named for this task.',
    lines: ['You are not signed in there.', 'This task has read trailhead-outfitters.com. What it read could go with me.'],
    answers: ['Go there signed out', 'Hold to use my logins there', "I'll finish it myself"],
  });
  assert.equal(await evaluate(`document.querySelector('${card} [data-assistant-pause-address]').children[1].textContent`), '?size=44&ref=trailhead-compare', 'the part from the question mark has its own line');
  // The risky yes is a hold: a press that ends early, and a bare click, say nothing.
  const logins = await steadyCentre('[data-assistant-pause-mine="logins"]');
  await pressAt(logins, 300);
  await pause(HOLD_MS + 300);
  assert.equal(await exists(card), true, 'letting go early answers nothing');
  assert.equal((await answers()).length, 1);
  // The early press can leave the card re-laid out, so the button is found again for the one that counts.
  await pressAt(await steadyCentre('[data-assistant-pause-mine="logins"]'), HOLD_MS + 400);
  await waitFor('the card to go', async () => !(await exists(card)));
  assert.deepEqual((await answers()).slice(1).map((a) => a[1]), ['logins'], 'held for the whole time, it said yes to logins');

  await show('3-going-back-hold', site({ kind: 'return', url: 'https://trailhead-outfitters.com/', host: 'trailhead-outfitters.com', site: 'trailhead-outfitters.com', current: 'summitsupply.com', read: ['summitsupply.com', 'peakgear.co.uk'], hold: true, signedIn: true, offers: siteOffers('return') }), {
    title: 'Next stop, trailhead-outfitters.com',
    body: 'I stopped before going back. This task has read summitsupply.com, peakgear.co.uk since it left trailhead-outfitters.com.',
    lines: ['You are signed in there. I will see what you see.', 'This task has read summitsupply.com, peakgear.co.uk. What it read could go with me.'],
    answers: ['Hold to go to trailhead-outfitters.com', "I'll finish it myself"],
  });
  await show('4-typing-into-another-site', site({ kind: 'typing', url: 'https://ads.example/', host: 'ads.example', site: 'ads.example', current: 'trailhead-outfitters.com', offers: siteOffers('typing') }), {
    title: 'Typing into ads.example',
    body: 'I stopped. The box is part of ads.example, inside this page, so what I type would go to ads.example.',
    lines: ['This task has read forum.example.net. What it read could go with me.'],
    answers: ['Type it', "I'll finish it myself"],
  });
  await show('5-page-went-by-itself', site({ kind: 'itself', url: 'https://evil.example/pay', host: 'evil.example', site: 'evil.example', read: [], offers: siteOffers('itself') }), {
    title: 'The page went to evil.example by itself',
    body: 'I have not read it yet.',
    lines: [],
    answers: ['Read it', 'Go back'],
  });
  await show('6-posting', postAsk('forum.example'), {
    title: 'I stopped before posting',
    body: 'The next step sends what I typed to forum.example, where others may see it.',
    lines: [],
    answers: ['Let it post', "I'll finish it myself"],
  });
  await show('7-long-address', site({ url: `https://www.peakgear.co.uk/boots/${'ridgeline-2-waterproof-'.repeat(8)}?size=44&ref=trailhead-compare`, host: 'www.peakgear.co.uk', site: 'peakgear.co.uk', read: [] }), {
    title: 'Next stop, www.peakgear.co.uk',
    body: 'I stopped before leaving forum.example.net. A page can ask me to go places you did not mean, so I check with you first.',
    lines: ['This address is long.'],
    answers: ['Go to www.peakgear.co.uk', "I'll finish it myself"],
  });
  await cleared();
});
