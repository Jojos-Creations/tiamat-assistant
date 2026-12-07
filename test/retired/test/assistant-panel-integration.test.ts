/**
 * The Assistant panel in the real, production-built app, with a stand-in for the model on this computer: "Give me a task" under
 * a page opens the panel beside its page, the panel shows the steps and the answer, and Stop and the steps line take a real click through
 * the cover that holds the rest of the workspace. ASSISTANT_PANEL_EVIDENCE_DIR saves a screenshot of each scene there,
 * in the dark and the light theme.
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

import { acquireExclusiveDesktopBuildLock } from './support/exclusive-desktop-build.js';
import { markAdsChosen } from './support/ads-chosen.js';

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = process.env.ASSISTANT_PANEL_EVIDENCE_DIR;

let electronProc: ChildProcess | null = null;
let userDataDir: string;
let releaseBuildLock: (() => void) | null = null;
let ws: WebSocket;
let server: Server;
let port: number;
let model: Server;
let modelPort: number;
let release = false;
let turns = 0;
const ANSWER = 'Room 1 is the cheapest: 56 a night for May 3 to 7.';
/** The ref of a link the prompt lists, so the first step is a real click; null when it lists none. */
const clickRef = (body: string): string | null => /ref=([\w-]+) link/.exec(body)?.[1] ?? null;

const errors: string[] = [];
let msgId = 0;
function send(method: string, params: Record<string, unknown> = {}): Promise<any> {
  return new Promise((resolve) => {
    const id = ++msgId;
    const handler = (ev: MessageEvent) => {
      const m = JSON.parse(ev.data as string);
      if (m.id !== id) return;
      ws.removeEventListener('message', handler as never);
      resolve(m.result ?? m);
    };
    ws.addEventListener('message', handler as never);
    ws.send(JSON.stringify({ id, method, params }));
  });
}
const evaluate = async (expression: string): Promise<any> => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }))?.result?.value;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const centre = (sel: string): Promise<{ x: number; y: number }> => evaluate(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
/** Whether a press in the middle of `sel` would land on it: on top in the app, and no page's own view still at its old size, which takes a press by where that view is. */
const takesPress = (sel: string) => evaluate(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e || document.querySelector('webview[data-view-pending]')) return false; const r = e.getBoundingClientRect(); return e.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); })()`);
/** Waits until `sel` has stopped moving and takes a press: the row settles after a panel opens or a page lands, and a press aimed at where it was a moment ago misses. */
async function waitForPressable(sel: string, timeoutMs = 30_000): Promise<void> {
  let was = '';
  await waitFor(`${sel} at rest where a press lands on it`, async () => {
    const now = JSON.stringify(await centre(sel));
    const still = now === was && (await takesPress(sel));
    was = now;
    await pause(400);
    return still;
  }, timeoutMs);
}
/** A real press of the mouse in the middle of `sel`, as a person's hand gives it: a scripted click moves no keyboard focus. */
async function press(sel: string): Promise<void> {
  const at = await centre(sel);
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: type === 'mouseMoved' ? 0 : 1, ...at });
}
/**
 * A press on the foot of the first shell band, where the panel headers stand. The band's middle is the title band's row now, whose
 * gaps take no focus, so a press there would leave the keyboard on nothing.
 */
async function pressBandFoot(): Promise<void> {
  const at = await evaluate(`(() => { const b = document.querySelector('[data-column-band]').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.bottom - 16 }; })()`);
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: type === 'mouseMoved' ? 0 : 1, ...at });
}
/** A real key, down and up. */
async function key(name: string, code: string, vk: number, modifiers = 0, text?: string): Promise<void> {
  await send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key: name, code, windowsVirtualKeyCode: vk, modifiers, ...(text ? { text } : {}) });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code, windowsVirtualKeyCode: vk, modifiers });
}
/** Lower-case letters typed on the keyboard, to wherever the keyboard is. */
async function keys(text: string): Promise<void> {
  for (const ch of text) await key(ch, `Key${ch.toUpperCase()}`, ch.toUpperCase().charCodeAt(0), 0, ch);
  await pause(300);
}
/** Where the keyboard is, and what the Assistant's field holds. */
const keyboard = (): Promise<{ inField: boolean; on: string; value: string }> => evaluate(`(() => { const a = document.activeElement; const field = document.querySelector('[data-assistant-footer] input'); return { inField: a === field, on: a?.getAttribute('aria-label') ?? a?.tagName ?? 'nothing', value: field?.value ?? '' }; })()`);
/** The row holds a slot it has just opened inert until its slide settles, which a hidden window draws slowly; keys pressed before then go nowhere. */
const inField = async (): Promise<unknown> => {
  await waitFor('the keyboard in the Assistant\'s field', async () => (await keyboard()).inField, 20_000);
  // The field can hold the keyboard for a frame before the row finishes opening and moves it, so it must hold it through a few more.
  await repaint(4);
  return waitFor('the keyboard still in the Assistant\'s field', async () => (await keyboard()).inField, 20_000);
};

/** A hidden window draws only when something changes, and a panel's size glide advances a frame at a time: this draws a few. */
async function repaint(frames: number): Promise<void> {
  for (let i = 0; i < frames; i++) {
    await evaluate(`document.documentElement.style.opacity = '${i % 2 ? '' : '0.9999'}'`);
    await pause(150);
  }
  await evaluate(`document.documentElement.style.opacity = ''`);
}
/** What a pause for a slide to settle comes to in a hidden window: frames are drawn until no panel is still growing or fading in. */
async function settle(): Promise<void> {
  const end = Date.now() + 25_000;
  await repaint(4);
  while (Date.now() < end && (await evaluate(`[...document.querySelectorAll('[data-panel-size-box]')].some((b) => /scale|opacity/.test(b.getAttribute('style') ?? ''))`)) === true) await repaint(2);
  await repaint(2);
}

async function waitFor<T>(what: string, fn: () => Promise<T | null | undefined | false>, timeoutMs = 20_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const v = await fn().catch(() => null);
    if (v) return v;
    // Before the page is attached there is nothing to draw, so it waits.
    await repaint(2).catch(() => pause(300));
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function shot(name: string, selector?: string): Promise<void> {
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  for (const mode of ['dark', 'light'] as const) {
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: mode }] });
    await waitFor(`the ${mode} theme`, () => evaluate(`getComputedStyle(document.documentElement).colorScheme === '${mode}'`));
    const clip = selector
      ? await evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: Math.max(0, r.left - 16), y: Math.max(0, r.top - 16), width: r.width + 32, height: r.height + 32, scale: 2 }; })()`)
      : undefined;
    let done = false;
    const capture = send('Page.captureScreenshot', { format: 'png', ...(clip ? { clip } : {}) }).finally(() => (done = true));
    for (let i = 0; !done; i++) {
      await evaluate(`document.documentElement.style.opacity = '${i % 2 ? '' : '0.9999'}'`);
      await pause(100);
    }
    await evaluate(`document.documentElement.style.opacity = ''`);
    writeFileSync(path.join(dir, `${name}-${mode}.png`), Buffer.from((await capture).data, 'base64'));
  }
}

before(async () => {
  releaseBuildLock = await acquireExclusiveDesktopBuildLock(repoRoot);
  execFileSync('npm', ['run', 'build:desktop'], { cwd: repoRoot, stdio: 'pipe' });
  server = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(`<!doctype html><meta charset="utf-8"><title>Rooms in Alfama</title><meta name="viewport" content="width=device-width"><body style="font-family:system-ui,sans-serif;margin:0;background:#fff;color:#1c2024"><header style="display:flex;justify-content:space-between;padding:14px 18px;border-bottom:1px solid #e0e1e6;font-weight:700"><span>Casa &amp; Quarto</span><a href="#" style="color:#60646c;text-decoration:none">Sign in</a></header><main style="padding:18px"><h1 style="margin:0 0 6px">Rooms in Alfama</h1><p style="color:#60646c;margin:0 0 16px">12 places for your dates</p><input id="q" aria-label="Search rooms" style="display:block;width:100%;box-sizing:border-box;margin:0 0 16px;padding:8px;font-size:16px">${[1,2,3,4].map((n) => `<a href="/room/${n}" style="display:block;height:150px;border-radius:10px;background:#b8c7e0;margin-bottom:10px"></a><p style="margin:0 0 18px">Room ${n} · ${50 + n * 6} a night</p>`).join('')}</main>`);
  });
  port = await new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port)));
  model = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', async () => {
      const n = ++turns;
      // Two quick steps, then each turn is held until the test lets the run answer: nine seconds at most, under the app's limit for one turn.
      const held = Date.now();
      if (n > 2) while (!release && Date.now() - held < 9000) await pause(200);
      else await pause(700);
      const input = release ? { type: 'done', value: ANSWER } : n === 1 && clickRef(body) ? { type: 'click', ref: clickRef(body) } : { type: 'scroll', value: n % 2 ? 'up' : 'down' };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 'msg_stub', type: 'message', role: 'assistant', model: 'stub', content: [{ type: 'tool_use', id: 'toolu_stub', name: 'propose_action', input }], stop_reason: 'tool_use', usage: { input_tokens: 10, output_tokens: 5 } }));
    });
  });
  modelPort = await new Promise<number>((resolve) => model.listen(0, '127.0.0.1', () => resolve((model.address() as { port: number }).port)));
  userDataDir = mkdtempSync(path.join(tmpdir(), 'sb-assistant-panel-'));
  markAdsChosen(userDataDir);
  const cdpPort = 9400 + Math.floor(Math.random() * 400);
  electronProc = spawn(electronPath as unknown as string, ['.', `--user-data-dir=${userDataDir}`, `--remote-debugging-port=${cdpPort}`, '--hidden'], { cwd: repoRoot, stdio: 'ignore', env: { ...process.env, ANTHROPIC_API_KEY: 'stub-key', ANTHROPIC_BASE_URL: `http://127.0.0.1:${modelPort}` } });
  const host = await waitFor('the app window', async () => {
    const list = (await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json()) as any[];
    return list.find((t) => t.type === 'page' && t.url.includes('desktop.html'));
  }, 30_000);
  ws = new WebSocket(host.webSocketDebuggerUrl);
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener('open', () => resolve(), { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  await send('Runtime.enable');
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  ws.addEventListener('message', (ev: MessageEvent) => {
    const m = JSON.parse(ev.data as string);
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails?.exception?.description ?? 'exception');
  });
  await waitFor('the row', () => evaluate(`document.querySelector('[aria-label="New view"]') !== null && document.querySelector('[data-assistant-button]') !== null`), 30_000);
  await settle();
});

after(async () => {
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



test('a task opens its Assistant panel beside the page, and Stop takes a click through the cover', async () => {
  const facts: Record<string, unknown> = {};
  const rect = (sel: string) => evaluate(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); return { left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom), width: Math.round(r.width) }; })()`);
  const type = (sel: string, text: string) => evaluate(`(() => { const field = [...document.querySelectorAll(${JSON.stringify(sel)})].find((i) => i.offsetHeight > 0); if (!field) return 'NO_FIELD'; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, ${JSON.stringify(text)}); field.dispatchEvent(new Event('input', { bubbles: true })); field.closest('form').requestSubmit(); return 'OK'; })()`);
  /** What a click in the middle of `sel` would land on. */
  const under = (sel: string) => evaluate(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return 'NO_ELEMENT'; const r = e.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return hit === e || e.contains(hit) ? 'itself' : hit?.hasAttribute('data-agent-workspace-cover') ? 'the cover' : hit?.tagName ?? 'nothing'; })()`);

  await evaluate(`document.querySelector('[aria-label="New view"]').click()`);
  await waitFor('the new page field', () => evaluate(`document.querySelector('[data-compose-form] [data-new-page-field]') !== null`));
  assert.equal(await type('[data-compose-form] [data-new-page-field]', `http://127.0.0.1:${port}/`), 'OK');
  await waitFor('the page', () => evaluate(`document.querySelector('[data-webview-ready="true"]') !== null`));
  await pause(2000);
  assert.equal(await evaluate(`document.querySelectorAll('input[placeholder="Give me a task"]').length`), 0, 'no task field under the page');
  await shot('1-page-before-a-task');

  assert.equal(await evaluate(`document.querySelector('[data-web-panel-footer] [data-give-task]')?.textContent`), 'Give me a task', '"Give me a task" is under the page');
  await shot('1b-give-me-a-task-under-the-page');
  await press('[data-web-panel-footer] [data-give-task]');
  await waitFor('the Assistant panel', () => evaluate(`document.querySelector('[data-assistant-panel]') !== null`));
  await settle();
  await inField();
  await keys('rooms');
  assert.deepEqual(await keyboard(), { inField: true, on: 'Assistant goal', value: 'rooms' }, 'picked with the mouse, what is typed next goes into the Assistant\'s field');
  await evaluate(`document.querySelector('[data-web-panel-footer] [data-give-task]').focus()`);
  assert.equal(await evaluate(`document.activeElement?.getAttribute('aria-label')`), 'Give me a task', 'control: the keyboard is on the button');
  await key('Enter', 'Enter', 13, 0, '\r');
  await settle();
  await inField();
  await keys('ab');
  assert.deepEqual(await keyboard(), { inField: true, on: 'Assistant goal', value: 'roomsab' }, 'picked with the keyboard too');
  assert.equal(await evaluate(`document.querySelectorAll('input[placeholder="Give me a task"]').length`), 1, 'control: the one task field is the Assistant panel\'s');
  assert.equal(await evaluate(`document.activeElement === document.querySelector('[data-assistant-footer] input')`), true, 'the keyboard is in the field');
  const page = await rect('[data-extra-webview]');
  const assistant = await rect('[data-assistant-panel]');
  const footer = await rect('[data-assistant-footer]');
  facts.opened = { page, assistant, footer };
  assert.equal(assistant.left >= page.right, true, 'the Assistant panel is to the right of its page');
  assert.equal(assistant.left - page.right < 60, true, 'and right beside it');
  // The row may rest a panel at a fraction of a pixel, so edges rounded one by one can differ by one from the width itself.
  assert.equal(assistant.width, page.width, 'it takes one whole slot, the width of the page beside it');
  assert.equal(footer.top >= assistant.bottom, true, 'the field is below the panel, not in it');
  const headerButtons = await evaluate(`[...document.querySelector('[data-assistant-panel]').closest('[data-panel-root]').querySelectorAll('[data-extra-window-title] button')].map((b) => b.getAttribute('aria-label'))`);
  facts.headerButtons = headerButtons;
  assert.equal(headerButtons.length < 3, true, 'never three buttons in a row in its header');
  await shot('2-assistant-opened-for-the-page');

  assert.equal(await type('[data-assistant-footer] input', 'Find the cheapest room in Alfama for May 3 to 7'), 'OK');
  await waitFor('the steps line', () => evaluate(`/[2-9] steps so far/.test(document.querySelector('[data-assistant-steps]')?.textContent ?? '')`), 30_000);
  await waitFor('the cover and its hole', () => evaluate(`(document.querySelector('[data-agent-workspace-cover]')?.style.clipPath ?? '').startsWith('polygon(evenodd')`));
  facts.working = { step: await evaluate(`document.querySelector('[data-assistant-step]')?.textContent`), steps: await evaluate(`document.querySelector('[data-assistant-steps]')?.textContent`) };
  assert.equal(await under('[data-extra-webview]'), 'the cover', 'control: the page under the task is covered');
  assert.equal(await under('[data-assistant-stop]'), 'itself', 'Stop takes the click');
  assert.equal(await under('[data-assistant-steps] button'), 'itself', 'so does the steps line');
  // A hidden bar takes no presses whatever covers it, so the hand brings it up first.
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', button: 'none', ...(await centre('[data-page-bar] [aria-label="More options"]')) });
  await waitFor('the page bar under the cover to come', () => evaluate(`document.querySelector('[data-page-bar]')?.hasAttribute('data-page-bar-ready') === true`), 20_000);
  for (const below of ['[data-web-panel-footer] [data-give-task]', '[data-page-bar] [aria-label="More options"]']) assert.equal(await under(below), 'the cover', `the cover reaches ${below}, under the frames`);
  // Panel footers sit inside the frames now, New view among them where Home is on screen, so each one drawn in the window must have the cover at its foot.
  const footers = (await evaluate(`JSON.stringify([...document.querySelectorAll('[data-panel-footer]')].map((f) => { const r = f.getBoundingClientRect(); const x = (Math.max(r.left, 0) + Math.min(r.right, innerWidth)) / 2; return { width: r.width, left: r.left, right: r.right, bottom: r.bottom, high: innerHeight, covered: document.elementFromPoint(x, r.bottom - 4)?.hasAttribute('data-agent-workspace-cover') === true }; }))`)) as string;
  const onScreen = (JSON.parse(footers) as { width: number; left: number; right: number; bottom: number; high: number; covered: boolean }[]).filter((f) => f.width > 20 && f.left >= 0 && f.right <= 1280 && f.bottom <= f.high);
  assert.equal(onScreen.length >= 2, true, 'control: the page\'s footer and the Assistant panel\'s are both in the window');
  assert.deepEqual(onScreen.filter((f) => !f.covered), [], 'the cover reaches the foot of every panel footer drawn in the window');
  // The space row stands in the window bar, outside the cover; its New space pill is the probe.
  assert.equal(await evaluate(`(() => { const link = document.querySelector('[data-space-row] [data-space-pill="create"]'); const r = link.getBoundingClientRect(); return link.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); })()`), true, 'and stops short of the window bar, whose space row stays usable');
  assert.equal(await evaluate(`document.querySelector('[data-assistant-footer] input').disabled`), true, 'the field is held while the task works');
  // The banner follows Stop's reach by a poll, and a page still resizing holds Stop out of reach for a moment, so it is gone shortly after Stop is, not with it.
  await waitFor('no banner with a second Cancel while Stop is on screen', () => evaluate(`document.querySelector('[data-agent-workspace-banner]') === null`), 10_000);
  await shot('3-task-working');
  await evaluate(`document.querySelector('[data-assistant-steps] button').click()`);
  await pause(400);
  facts.stepsOpen = await evaluate(`[...document.querySelectorAll('[data-assistant-panel] [data-receipt-turn]')].map((e) => e.textContent)`);
  assert.equal((facts.stepsOpen as string[]).length >= 2, true, 'the line opens to the steps');
  await shot('4-steps-opened');

  release = true;
  await waitFor('the answer', () => evaluate(`document.querySelector('[data-assistant-answer]') !== null`), 30_000);
  await pause(1000);
  assert.equal(await evaluate(`document.querySelector('[data-assistant-answer]').textContent`), ANSWER);
  assert.equal(await evaluate(`document.querySelector('[data-assistant-stop]') === null`), true, 'nothing to stop once it ended');
  assert.equal(await evaluate(`document.querySelector('[data-agent-workspace-cover]') === null`), true, 'the workspace is the person\'s again');
  // At this step a panel's footer waits behind its frame until the panel is hovered, and the page's guest keeps the pointer from the host: reach for the footer as a hand would, at the frame's foot.
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', button: 'none', ...(await centre('[data-web-panel-footer] [data-give-task]')) });
  await pause(800);
  assert.equal(await under('[data-web-panel-footer] [data-give-task]'), 'itself', 'control: with no task working the footer takes the click');
  assert.equal(await evaluate(`document.querySelector('[data-assistant-footer] input').placeholder`), 'What next?');
  await shot('5-answer');

  // After any press in the workspace the keyboard is on something, not on nothing: the request has to take it from there.
  await pressBandFoot();
  await pause(300);
  const elsewhere = await keyboard();
  assert.equal(elsewhere.inField === false && elsewhere.on !== 'BODY', true, `control: after a press on the band the keyboard is on something else (${elsewhere.on})`);
  await key('å', 'KeyA', 65, 1);
  await pause(1000);
  await inField();
  await keys('cd');
  assert.deepEqual(await keyboard(), { inField: true, on: 'Assistant goal', value: 'cd' }, 'Option+A puts the keyboard in the Assistant\'s field, and what is typed goes there');
  // A press inside the page while the field is still being held: the page keeps the keyboard, and nothing typed there reaches the Assistant.
  const inPage = (expr: string) => evaluate(`document.querySelector('[data-extra-webview] webview').executeJavaScript(${JSON.stringify(expr)})`);
  await inPage(`window.scrollTo(0, 0)`);
  const pageField = await evaluate(`(async () => { const w = document.querySelector('[data-extra-webview] webview'); const o = w.getBoundingClientRect(); const r = await w.executeJavaScript("(() => { const r = document.getElementById('q').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: innerWidth }; })()"); const scale = o.width / r.w; return { x: o.left + r.x * scale, y: o.top + r.y * scale }; })()`);
  let typedInPage = '';
  for (const [after, letter] of [[500, 'x'], [1500, 'y'], [3000, 'z']] as const) {
    await pressBandFoot();
    await pause(300);
    await key('å', 'KeyA', 65, 1);
    await waitFor('the keyboard in the Assistant\'s field', async () => (await keyboard()).inField, 20_000);
    await pause(after);
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: type === 'mouseMoved' ? 0 : 1, ...pageField });
    await pause(200);
    await keys(letter);
    typedInPage += letter;
    await pause(400);
    assert.equal(await inPage(`document.activeElement?.id`), 'q', `control: ${after} ms into the hold the press reached the page's own field`);
    assert.deepEqual({ page: await inPage(`document.getElementById('q').value`), assistant: (await keyboard()).value, inField: (await keyboard()).inField }, { page: typedInPage, assistant: 'cd', inField: false }, `${after} ms after the Assistant was asked for, what is typed after a press in the page goes to the page, not to the task field`);
  }

  await pressBandFoot();
  await pause(300);
  assert.equal((await keyboard()).inField, false, 'control: the keyboard left the field again');
  // History has slid out of the window by now: a hand brings Home back with its dot, then points at History, whose head shows on hover.
  await press('[data-dot]');
  await settle();
  // The head shows while the hand is over the frame, and only then is its button where a press can reach it.
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', button: 'none', ...(await centre('[data-panel-root]:not([data-panel-title])')) });
  await pause(800);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', button: 'none', ...(await centre('[data-assistant-button]')) });
  await pause(800);
  await press('[data-assistant-button]');
  await settle();
  await inField();
  await keys('ef');
  assert.deepEqual(await keyboard(), { inField: true, on: 'Assistant goal', value: 'cdef' }, 'History\'s Assistant button does the same');

  assert.equal(await evaluate(`document.querySelectorAll('[data-assistant-panel]').length`), 1, 'in the panel the page already has');

  release = false;
  assert.equal(await type('[data-assistant-footer] input', 'And the second cheapest'), 'OK');
  await waitFor('the second task working', () => evaluate(`document.querySelector('[data-assistant-stop]') !== null`), 30_000);
  assert.equal(await evaluate(`document.querySelectorAll('[data-assistant-panel]').length`), 1, 'the next task on the page uses the same Assistant panel');
  const stops = turns;
  await waitForPressable('[data-assistant-stop]');
  const stopAt = await centre('[data-assistant-stop]');
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...stopAt });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...stopAt });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...stopAt });
  await waitFor('the run to stop', () => evaluate(`[...document.querySelectorAll('[data-assistant-outcome]')].at(-1)?.textContent === 'Stopped' && document.querySelectorAll('[data-assistant-outcome]').length === 2`), 20_000);
  facts.turnsAtStop = stops;
  assert.deepEqual(errors, [], 'nothing threw in the window');
  if (dir) writeFileSync(path.join(dir, 'facts.json'), JSON.stringify(facts, null, 2));
});

// Before the test that adds a second page: a new page lands right of Home, so its footer would come first in the document.
test('a task given on a page that fills the window sends the page back to its slot, and Stop takes a real click', async () => {

  await evaluate(`document.querySelector('[data-web-panel-footer] [data-give-task]').focus()`);
  await key('Enter', 'Enter', 13, 1);
  await waitFor('the page to fill the window', () => evaluate(`(() => { const r = document.querySelector('[data-panel-maximized]')?.getBoundingClientRect(); return r !== undefined && r.width >= window.innerWidth - 2; })()`));
  await settle();
  assert.equal(await evaluate(`document.querySelector('[data-panel-maximized] webview') !== null`), true, 'control: it is the page that fills the window');

  release = false;
  // The task is given the way a person can give one from here: Option+A, then typed blind into the field under the page.
  await key('å', 'KeyA', 65, 1);
  await waitFor('the keyboard in the Assistant\'s field', async () => (await keyboard()).inField, 20_000);
  await keys('largest');
  await key('Enter', 'Enter', 13, 0, '\r');
  await waitFor('the task working', () => evaluate(`document.querySelector('[data-assistant-stop]') !== null`), 30_000);
  // A page that fills the window is over the cover and over the panel's Stop, so the task takes it back to its slot.
  await waitFor('the page back in its slot', () => evaluate(`document.querySelector('[data-panel-maximized]') === null`), 20_000);
  // The row is still settling as the page lands, and a press aimed at where Stop was a moment ago would miss it.
  await waitForPressable('[data-assistant-stop]');
  await waitFor('the banner to go, with Stop in reach', () => evaluate(`document.querySelector('[data-agent-workspace-banner]') === null`), 10_000);
  await shot('6-task-on-a-page-that-filled-the-window');
  await press('[data-assistant-stop]');
  await waitFor('the run to stop', () => evaluate(`[...document.querySelectorAll('[data-assistant-outcome]')].at(-1)?.textContent === 'Stopped' && document.querySelector('[data-assistant-stop]') === null`), 20_000);
  assert.deepEqual(errors, [], 'nothing threw in the window');
});

test('while a task works, a sideways wheel and the row\'s keys inside the Assistant panel leave the row where it is', async () => {
  const left = (sel: string): Promise<number | null> => evaluate(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); return e ? Math.round(e.getBoundingClientRect().left) : null; })()`);
  const type = (sel: string, text: string) => evaluate(`(() => { const field = [...document.querySelectorAll(${JSON.stringify(sel)})].find((i) => i.offsetHeight > 0); if (!field) return 'NO_FIELD'; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, ${JSON.stringify(text)}); field.dispatchEvent(new Event('input', { bubbles: true })); field.closest('form').requestSubmit(); return 'OK'; })()`);
  const swipe = async (): Promise<void> => {
    const at = await centre('[data-assistant-panel]');
    for (let i = 0; i < 3; i++) {
      // Toward the row's start: the row rests at its end with the Assistant panel last, so a wheel the other way has nowhere to go.
      await send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...at, deltaX: -300, deltaY: 0 });
      await pause(250);
    }
    await pause(1200);
  };
  const KEYS: [key: string, code: number, modifiers: number][] = [['ArrowRight', 39, 0], ['ArrowLeft', 37, 0], ['End', 35, 0], ['Home', 36, 0], ['ArrowLeft', 37, 1], ['ArrowLeft', 37, 2]];

  // One more page, so the row is wider than the window and has somewhere to go; the control at the end proves it has.
  await evaluate(`document.querySelector('[aria-label="New view"]').click()`);
  await waitFor('the new page field', () => evaluate(`document.querySelector('[data-compose-form] [data-new-page-field]') !== null`));
  assert.equal(await type('[data-compose-form] [data-new-page-field]', `http://127.0.0.1:${port}/?second`), 'OK');
  await waitFor('the second page', () => evaluate(`document.querySelectorAll('[data-extra-webview] webview').length >= 2`));
  await settle();

  release = false;
  // The Embla row leaves the document exactly as tall as the window; a spacer gives it room to scroll, so the hold below has something to hold.
  await evaluate(`(() => { const s = document.createElement('div'); s.setAttribute('data-spare-scroll', ''); s.style.height = '200px'; document.body.appendChild(s); })()`);
  assert.equal(await evaluate(`document.documentElement.scrollHeight > innerHeight`), true, 'control: the document has room to scroll');
  assert.equal(await type('[data-assistant-footer] input', 'Which room has a balcony'), 'OK');
  await waitFor('the task working, its panel in the window and the hole over it', () => evaluate(`document.querySelector('[data-assistant-stop]') !== null && (document.querySelector('[data-agent-workspace-cover]')?.style.clipPath ?? '').startsWith('polygon(evenodd')`), 30_000);
  await settle();
  const before = await left('[data-assistant-panel]');

  await swipe();
  assert.equal(await left('[data-assistant-panel]'), before, 'a sideways wheel over the panel does not move the row');
  await evaluate(`window.scrollTo(0, 27)`);
  await settle();
  assert.equal(await evaluate(`window.scrollY`), 0, 'the document does not scroll out from under the cover');
  await evaluate(`document.querySelector('[data-assistant-stop]').focus()`);
  assert.equal(await evaluate(`document.activeElement === document.querySelector('[data-assistant-stop]')`), true, 'control: the keyboard is on Stop');
  for (const [key, code, modifiers] of KEYS) {
    for (const kind of ['rawKeyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type: kind, key, code: key, windowsVirtualKeyCode: code, modifiers });
    await pause(700);
    assert.equal(await left('[data-assistant-panel]'), before, `${modifiers === 1 ? 'Alt+' : modifiers === 2 ? 'Ctrl+' : ''}${key} with the keyboard on Stop does not move the row`);
  }
  assert.equal(await evaluate(`(() => { const e = document.querySelector('[data-assistant-stop]'); const r = e.getBoundingClientRect(); return e.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); })()`), true, 'Stop still takes a click');

  release = true;
  await waitFor('the task to end', () => evaluate(`document.querySelector('[data-assistant-stop]') === null && document.querySelector('[data-agent-workspace-cover]') === null`), 30_000);
  await pause(1000);
  const free = await left('[data-assistant-panel]');
  await swipe();
  assert.equal((await left('[data-assistant-panel]')) !== free, true, 'control: with no task working the same wheel moves the row');
  await evaluate(`window.scrollTo(0, 27)`);
  await settle();
  assert.equal((await evaluate(`window.scrollY`)) > 0, true, 'control: with no task working the document scrolls');
  await evaluate(`window.scrollTo(0, 0)`);
  await evaluate(`document.querySelector('[data-spare-scroll]').remove()`);
  assert.deepEqual(errors, [], 'nothing threw in the window');
});
