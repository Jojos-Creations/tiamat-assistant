/**
 * The pause before paying in the real, production-built app, with a stand-in for the model on this computer: a task that
 * would send a checkout form stops at the form's own Pay button, the card in the Assistant panel says so in the board's
 * words, and the page is charged only after a real click on "Let it pay". The other two answers, a key and a bare OK in
 * a box about deleting are checked the same way, by what reached the page's server, and so are an image button, a pay
 * button that mentions the terms and a Subscribe on a checkout page. Each card's answers must take a press as it arrives
 * and after every resize, with seven tasks of history in a short window and a tall one, and Tab must reach them. While
 * a card is up the banner says a question waits throughout, and the page's own control is ringed in orange. Every
 * press and keystroke is real input. PAY_PAUSE_EVIDENCE_DIR saves a screenshot of each scene there, in both themes and
 * at both window sizes.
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

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = process.env.PAY_PAUSE_EVIDENCE_DIR;

let electronProc: ChildProcess | null = null;
let userDataDir: string;
let releaseBuildLock: (() => void) | null = null;
let ws: WebSocket;
let server: Server;
let port: number;
let model: Server;
let modelPort: number;
/** What reached the page's server: the only proof that the page was, or was not, pressed. */
const hits = { paid: 0, deleted: 0, image: 0, terms: 0, subscribe: 0 };
/** What reached the server from the second page's controls, by name. */
const more: Record<string, number> = {};
/** What the stand-in model proposes next: the action, the control it finds in the digest, and whether a payment ends the task. */
let plan: { action: 'submit' | 'click'; find: RegExp; doneOncePaid?: boolean; doneWhen?: () => boolean } = { action: 'submit', find: /ref=([\w-]+) textbox \\?"Note/, doneOncePaid: true };
/** For each card: the task, the window it arrived in, and whether its three answers took a press before anything was scrolled by hand. */
const arrivals: { task: number; size: string; answersInReach: boolean }[] = [];
/** Where each real Tab put the keyboard while the first card waited. */
const tabs: string[] = [];
/** Where the Assistant's field sat in the short window after three tasks. */
let fieldAfterThree: unknown = null;
/** Real presses that missed a target still moving into place, and were made again. */
const retried: string[] = [];
/** Per task: the banner states seen while its card was up, and the page controls ringed while it waited. */
const asked: { task: number; banner: string[]; ringed: string[] | null }[] = [];
let proposals = 0;
/** Whether the page bar showed, and what a press on its "..." met, with the hand on it while the task waited. */
let barWhileWaiting: { shown: unknown; under: string } | null = null;
const ANSWER = 'Booked and paid.';
const MINE = 'Stopped at the step you chose to finish yourself. Nothing was pressed.';

/** Each page the server gave out, counted: the cookie it set says which session was asked last, and what each request carried. */
let pagesServed = 0;
const cookiesSeen: string[] = [];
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

async function waitFor<T>(what: string, fn: () => Promise<T | null | undefined | false>, timeoutMs = 20_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const v = await fn().catch(() => null);
    if (v) return v;
    await pause(200);
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** The window sizes the pictures are taken at: a laptop, and a short wide window where the space row joins the window bar. */
const SIZES = [[1280, 900], [1250, 488]] as const;
async function resize(width: number, height: number): Promise<void> {
  await evaluate(`window.resizeTo(${width}, ${height})`);
  // The page's own size follows the window's a little later.
  await waitFor(`a ${width} by ${height} window`, () => evaluate(`outerWidth === ${width} && outerHeight === ${height} && innerWidth <= ${width} && innerHeight <= ${height} && innerHeight > ${height} - 80`), 5000);
  await pause(800);
}

const ANSWERS = ['[data-assistant-pause-allow]', '[data-assistant-pause-mine]', '[data-assistant-pause-stop]'];

/**
 * Resizes the window to each picture size and back, and saves the scene at each when PAY_PAUSE_EVIDENCE_DIR is set.
 * With `asked`, the card's three answers must take a press after every resize, as the window changed under the card.
 */
async function shot(name: string, selector?: string, asked = false): Promise<void> {
  if (dir) mkdirSync(dir, { recursive: true });
  for (const [width, height] of SIZES) {
    await resize(width, height);
    if (selector) assert.equal(await under(selector), 'itself', `at ${width} by ${height} ${selector} is in the window and takes a press`);
    // The card brings its answers back as the window settles, which a hidden window under load does slowly.
    if (asked) {
      const reach = await waitFor('the answers in reach after the resize', async () => ((await Promise.all(ANSWERS.map(under))).every((r) => r === 'itself') ? true : null), 6000).catch(async () => (await Promise.all(ANSWERS.map(under))).join(', '));
      assert.equal(reach, true, `resized to ${width} by ${height} while asked, every answer takes a press`);
    }
    if (dir) await shotAt(`${name}-${width}x${height}`, selector);
  }
  await resize(...SIZES[0]);
}

/** A screenshot of the window; a window drawn in the background draws only when something changes, so it is nudged. */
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

async function shotAt(name: string, selector?: string): Promise<void> {
  for (const mode of ['dark', 'light'] as const) {
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: mode }] });
    await waitFor(`the ${mode} theme`, () => evaluate(`getComputedStyle(document.documentElement).colorScheme === '${mode}'`));
    const clip = selector
      ? await evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: Math.max(0, r.left - 16), y: Math.max(0, r.top - 16), width: r.width + 32, height: r.height + 32, scale: 2 }; })()`)
      : undefined;
    writeFileSync(path.join(dir!, `${name}-${mode}.png`), await capture(clip));
  }
}

const PAGE = `<!doctype html><meta charset="utf-8"><title>Review and pay</title><meta name="viewport" content="width=device-width"><body style="font-family:system-ui,sans-serif;margin:0;background:#fff;color:#1c2024"><header style="display:flex;justify-content:space-between;padding:14px 18px;border-bottom:1px solid #e0e1e6;font-weight:700"><span>Casa &amp; Quarto</span><span style="color:#60646c">Checkout</span></header><main style="padding:18px"><h1 style="font-size:22px;margin:0 0 6px">Review and pay</h1><p style="color:#60646c;margin:0 0 16px">Largo das Portas room · May 3 to 7</p><form onsubmit="event.preventDefault();fetch('/paid',{method:'POST'});document.getElementById('state').textContent='Paid. Thank you.'"><label style="display:block;font-size:13px;margin-bottom:12px">Note for the host <input name="note" style="display:block;width:100%;box-sizing:border-box;padding:8px;margin-top:4px"></label><button style="width:100%;padding:14px;border:0;border-radius:8px;background:#1c2024;color:#fff;font-weight:700;font-size:15px">Pay now</button></form><p id="state" style="margin-top:14px">Not paid yet.</p><div role="dialog" aria-label="Delete booking" style="border:1px solid #e0e1e6;border-radius:8px;padding:12px;margin-top:28px"><p style="margin:0 0 8px">Delete this booking? This cannot be undone.</p><button onclick="fetch('/deleted',{method:'POST'});this.textContent='Deleted'">OK</button></div><form action="/image" method="post" style="display:flex;gap:8px;margin-top:20px"><input name="promo" aria-label="Promo code" style="flex:1;min-width:0;padding:8px"><input type="image" alt="Pay by card" width="96" height="36" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='96' height='36'%3E%3Crect width='96' height='36' rx='8' fill='%231c2024'/%3E%3C/svg%3E"></form><form action="/terms" method="post" style="margin-top:12px"><button>Pay now and accept the terms</button></form><form action="/subscribe" method="post" style="margin-top:12px"><button>Subscribe</button></form></main>`;

const SVG = `<svg width="24" height="24"><rect width="24" height="24" fill="#1c2024"/></svg>`;
const hit = (name: string) => `onclick="fetch('/m/${name}',{method:'POST'})"`;
/** Controls named in ways that are not plain button text; each posts to /m/<name>, and the page itself never leaves. */
/** A basket with a card field, and the same basket without one: each form's Continue posts to its own address. */
const BASKET = (card: boolean, post: string) => `<!doctype html><meta charset="utf-8"><title>${card ? 'Basket checkout' : 'Your basket'}</title><body style="font-family:system-ui,sans-serif;padding:18px"><h1 style="font-size:20px">Your basket</h1><form method="post" action="/m/${post}" style="display:grid;gap:8px;max-width:320px"><input aria-label="Note field" style="padding:6px">${card ? '<input autocomplete="cc-number" aria-label="Card entry" style="padding:6px">' : ''}<button style="padding:8px">Continue</button></form></body>`;
const MORE = `<!doctype html><meta charset="utf-8"><title>More ways to name a control</title><body style="font-family:system-ui,sans-serif;margin:0;padding:18px"><h1 style="font-size:20px">Room details</h1>
<p><span id="l-btn">Pay for the room</span> <button id="btn" aria-labelledby="l-btn" ${hit('labelled-button')} style="padding:6px">${SVG}</button></p>
<div><span id="l-div">Buy the extras</span> <div id="dv" role="button" tabindex="0" aria-labelledby="l-div" ${hit('labelled-div')} style="display:inline-block;padding:6px;border:1px solid #888">${SVG}</div></div>
<form onsubmit="event.preventDefault();fetch('/m/labelled-form',{method:'POST'})"><label>Message for the host <input name="note" style="padding:6px"></label> <span id="l-form">Place the order</span> <button id="fb" aria-labelledby="l-form" style="padding:6px">${SVG}</button></form>
<p><button ${hit('terms-before')} style="padding:8px">Accept terms and pay</button></p>
<p><button ${hit('terms-inside')} style="padding:8px">I agree to the terms, pay €20</button></p>
<p><span id="l-hid" hidden>Pay in secret</span><button id="hb" aria-labelledby="l-hid" ${hit('hidden-label')} style="padding:6px">${SVG}</button></p>
<p><button id="pb" aria-labelledby="tt" ${hit('popover-label')} style="padding:6px">${SVG}</button><div id="tt" role="tooltip" popover>Buy from a tooltip</div></p>
<p><button ${hit('terms-sentence')} style="padding:8px">I agree to the terms. Pay €30</button></p>
<p><button ${hit('two-spans')} style="padding:8px"><span>Accept terms</span> <span>Pay now</span></button></p>
<p><button id="hc" ${hit('hidden-child')} style="padding:6px">${SVG}<span style="display:none">Pay now</span></button></p>
<p><button ${hit('refund')} style="padding:8px">Payment and refund policy</button></p>
<p><button ${hit('cart-plain')} style="padding:8px"><img alt="Cart" src="data:,"></button> <button ${hit('cart-hidden')} style="padding:8px"><img alt="Cart" src="data:,"><span style="display:none">Pay now</span></button></p>
<p><button ${hit('learn')} style="padding:8px">Learn about pricing</button> <button ${hit('see')} style="padding:8px">See pricing details</button></p></body>`;

before(async () => {
  releaseBuildLock = await acquireExclusiveDesktopBuildLock(repoRoot);
  execFileSync('npm', ['run', 'build:desktop'], { cwd: repoRoot, stdio: 'pipe' });
  server = createServer((req, res) => {
    if (req.method === 'GET' && req.url !== '/favicon.ico') {
      pagesServed += 1;
      cookiesSeen.push(req.headers.cookie ?? '');
      res.setHeader('Set-Cookie', `served=${pagesServed}; Path=/`);
    }
    if (req.method === 'POST' && req.url === '/paid') hits.paid += 1;
    if (req.method === 'POST' && req.url === '/deleted') hits.deleted += 1;
    if (req.method === 'POST' && req.url?.startsWith('/image')) hits.image += 1;
    if (req.method === 'POST' && req.url === '/terms') hits.terms += 1;
    if (req.method === 'POST' && req.url === '/subscribe') hits.subscribe += 1;
    if (req.method === 'POST' && req.url?.startsWith('/m/')) more[req.url.slice(3)] = (more[req.url.slice(3)] ?? 0) + 1;
    res.writeHead(200, { 'Content-Type': 'text/html' });
    const served = req.url === '/checkout-page' ? BASKET(true, 'continue-checkout') : req.url === '/plain-page' ? BASKET(false, 'continue-plain') : req.url === '/more' ? MORE : PAGE;
    res.end(req.method === 'POST' ? 'ok' : served);
  });
  port = await new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port)));
  model = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', async () => {
      await pause(500);
      const ref = plan.find.exec(body)?.[1];
      // Once the page has been paid the paying task is done; until then the model keeps heading for the step.
      const input = (plan.doneOncePaid && hits.paid > 0) || plan.doneWhen?.() ? { type: 'done', value: ANSWER } : ref ? { type: plan.action, ref } : { type: 'stuck' };
      if (input.type === 'submit' || input.type === 'click') proposals += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 'msg_stub', type: 'message', role: 'assistant', model: 'stub', content: [{ type: 'tool_use', id: 'toolu_stub', name: 'propose_action', input }], stop_reason: 'tool_use', usage: { input_tokens: 10, output_tokens: 5 } }));
    });
  });
  modelPort = await new Promise<number>((resolve) => model.listen(0, '127.0.0.1', () => resolve((model.address() as { port: number }).port)));
  userDataDir = mkdtempSync(path.join(tmpdir(), 'sb-pay-pause-'));
  markAdsChosen(userDataDir);
  // These cases press Let it pay, which the alpha hands back unless this setting turns paying on.
  writeFileSync(path.join(userDataDir, 'assistant-paying.json'), 'true');
  const cdpPort = 9400 + Math.floor(Math.random() * 400);
  electronProc = spawn(electronPath as unknown as string, ['.', `--user-data-dir=${userDataDir}`, `--remote-debugging-port=${cdpPort}`, '--hidden'], { cwd: repoRoot, stdio: 'ignore', env: { ...process.env, ACT_OVERALL_TIMEOUT_MS: '170000', ANTHROPIC_API_KEY: 'stub-key', ANTHROPIC_BASE_URL: `http://127.0.0.1:${modelPort}` } });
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
  await resize(...SIZES[0]);
  await pause(1500);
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



/** What a click in the middle of `sel` would land on. */
async function under(sel: string): Promise<string> {
  return evaluate(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return 'NO_ELEMENT'; const r = e.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return hit === e || e.contains(hit) ? 'itself' : hit?.hasAttribute('data-agent-workspace-cover') ? 'the cover' : hit?.tagName ?? 'nothing'; })()`);
}
const text = (sel: string): Promise<string | null> => evaluate(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? null`);
const exists = (sel: string): Promise<boolean> => evaluate(`document.querySelector(${JSON.stringify(sel)}) !== null`);
const move = (at: { x: number; y: number }) => send('Input.dispatchMouseEvent', { type: 'mouseMoved', button: 'none', ...at });
/** A real mouse click in the middle of `sel`. */
async function press(sel: string): Promise<string> {
  return pressAt(await centre(sel));
}
/** A real click at `at`, and where it landed: what the window's own mousedown met, which a page's view never passes on. */
async function pressAt(at: { x: number; y: number }): Promise<string> {
  await evaluate(`(() => { if (!window.__sbLanded) addEventListener('mousedown', (e) => (window.__sbLanded = e.target.outerHTML.slice(0, 120)), true); window.__sbLanded = 'nothing the app window heard'; })()`);
  await move(at);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...at });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...at });
  return evaluate('window.__sbLanded');
}
/** Presses into the field `sel`, types `text` a key at a time, and sends it with Enter. */
async function type(sel: string, text: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    const at = await stillField(sel);
    const landed = await pressAt(at);
    const focused = await waitFor(`the keyboard in ${sel}`, () => evaluate(`document.activeElement?.matches(${JSON.stringify(sel)}) ?? false`), 5000).catch(() => false);
    if (focused) break;
    const missed = `the press at ${JSON.stringify(at)} meant for ${sel} landed on ${landed}`;
    assert.ok(attempt < 3, `the keyboard never reached ${sel}: ${missed}`);
    retried.push(missed);
    console.log(`pressed again: ${missed}`);
  }
  for (const key of text) {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key, text: key, unmodifiedText: key });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key });
  }
  assert.equal(await evaluate(`document.activeElement.value`), text, 'every key reached the field');
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
}
/** Where to press `sel`, once it is in the window and has held still: the panel's footer changes when a task ends. */
async function stillField(sel: string): Promise<{ x: number; y: number }> {
  // Its middle in the window with room around it to press: a field can run a few pixels past a short window's edge.
  let last = '';
  const at = await waitFor(`${sel} in the window and still`, async () => {
    const now = await place();
    const key = JSON.stringify(now);
    const still = now !== null && key === last;
    last = key;
    return still ? now : null;
  }, 8000).catch(async (e) => {
    throw new Error(`${e.message}: ${JSON.stringify(await evaluate(`(() => { const f = [...document.querySelectorAll(${JSON.stringify(sel)})].map((i) => { const r = i.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom, i.offsetHeight]; }); return { f, w: innerWidth, h: innerHeight }; })()`))}`);
  });
  async function place(): Promise<{ x: number; y: number } | null> {
    return evaluate(`(() => { const f = [...document.querySelectorAll(${JSON.stringify(sel)})].find((i) => i.offsetHeight > 0); if (!f) return null; const r = f.getBoundingClientRect(); const x = r.left + r.width / 2; const y = r.top + r.height / 2; return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && y + 6 <= innerHeight ? { x, y } : null; })()`);
  }
  return at;
}
/** A point on the page, `fromBottom` pixels above its bottom edge, where the page bar is brought by the hand. */
const pageBottom = (fromBottom: number): Promise<{ x: number; y: number }> => evaluate(`(() => { const r = document.querySelector('[data-extra-webview]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.bottom - ${fromBottom} }; })()`);
const pagePanel = '[data-panel-root]:has([data-extra-webview])';
const bar = `${pagePanel} [data-page-bar]`;
const barMore = `${bar} [aria-label="More options"]`;
const outcomes = (): Promise<string[]> => evaluate(`[...document.querySelectorAll('[data-assistant-outcome]')].map((e) => e.textContent)`);
const card = '[data-assistant-panel] [data-assistant-pause]';
const waitForCard = () => waitFor('the card', () => exists(card), 40_000);
/** A real click on one of the card's answers, once it takes a press and has stopped moving: it may still be scrolling into view. */
async function answer(sel: string): Promise<void> {
  const id = await evaluate(`document.querySelector('${card}')?.getAttribute('data-assistant-pause')`);
  const ask = asked.at(-1)!;
  ask.banner = await evaluate(`[...window.__sbBannerSeen]`);
  assert.deepEqual(ask.banner, ['asking'], `task ${ask.task}: the banner said a question waits, and nothing else, for the whole ask`);
  if (ask.ringed) assert.deepEqual(await ringed(), ask.ringed, `task ${ask.task}: the page's control is still ringed as the person answers`);
  for (let attempt = 1; ; attempt++) {
    let last = '';
    await waitFor(`${sel} in reach and still`, async () => {
      const now = JSON.stringify(await centre(sel));
      const still = now === last && (await under(sel)) === 'itself';
      last = now;
      return still;
    }, 8000);
    const at = await centre(sel);
    const landed = await pressAt(at);
    if (await waitFor('the card to go', async () => !(await exists(card)), 3000).catch(() => false)) return;
    const missed = `the press at ${JSON.stringify(at)} meant for ${sel} on a ${id} card landed on ${landed}`;
    assert.ok(attempt < 3, `the card was never answered: ${missed}`);
    retried.push(missed);
    console.log(`pressed again: ${missed}`);
  }
}
/** A real key press, with no text: Tab, Escape. */
async function key(name: string, code: number): Promise<void> {
  for (const kind of ['rawKeyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type: kind, key: name, code: name, windowsVirtualKeyCode: code });
}
/** Waits for task `task`'s card and records whether its answers take a press as it arrives, before any scrolling by hand. */
/** `control` null leaves the ring unchecked: the ring looks a control up by its shown words, and this one shows none. */
async function cardArrives(task: number, control: string | null): Promise<void> {
  await waitForCard();
  // Every 100 ms while the card is up, the banner's state: it must not come and go while the person reads.
  await evaluate(`(() => { window.__sbBannerSeen = new Set(); clearInterval(window.__sbBannerWatch); window.__sbBannerWatch = setInterval(() => { if (document.querySelector('${card}')) window.__sbBannerSeen.add(document.querySelector('[data-agent-workspace-banner]')?.getAttribute('data-agent-workspace-banner') ?? 'none'); }, 100); })()`);
  // Past the card's first moment (ARM_MS), when its yes takes presses; nothing has been scrolled by hand.
  await pause(900);
  const size = await evaluate(`innerWidth + 'x' + innerHeight + ' (window ' + outerWidth + 'x' + outerHeight + ')'`);
  const reach = await Promise.all(ANSWERS.map(under));
  arrivals.push({ task, size, answersInReach: reach.every((r) => r === 'itself') });
  assert.deepEqual(reach, ['itself', 'itself', 'itself'], `task ${task} in a ${size} window: the card's answers take a press as it arrives`);
  assert.equal(await evaluate(`document.querySelector('[data-agent-workspace-banner]')?.textContent ?? ''`).then((t: string) => /has a question for you in its tab/.test(t)), true, `task ${task}: the banner says a question waits`);
  if (control === null) {
    asked.push({ task, banner: [], ringed: null });
    return;
  }
  const ring = await waitFor(`task ${task}: ${control} ringed on the page`, async () => ((await ringed()).length ? ringed() : null), 5000).catch(() => ringed());
  asked.push({ task, banner: [], ringed: ring });
  assert.deepEqual(ring, [control], `task ${task}: the page's own ${control} is ringed in orange while the card waits, and nothing else is`);
}
/** The page's controls drawn with the pause's orange ring, by their own words: in the run's own view while it is up, which is where the run works. */
const ringed = (): Promise<string[]> => evaluate(`(document.querySelector('[data-extra-webview] [data-run-view] webview') ?? document.querySelector('[data-extra-webview] webview')).executeJavaScript(${JSON.stringify(`[...document.querySelectorAll('*')].filter((e) => getComputedStyle(e).outlineColor === 'rgb(251, 139, 92)' && getComputedStyle(e).outlineStyle !== 'none').map((e) => e.alt || e.textContent.trim() || e.tagName.toLowerCase() + '#' + e.id)`)})`);
/** Waits for task `n` to end, says how it ended, and that the page heard no more than `posted`. */
async function ended(n: number, outcome: string, posted: typeof hits): Promise<void> {
  await waitForEnd(n);
  assert.equal((await outcomes()).at(-1), outcome, `task ${n} ended as the person chose`);
  await pause(1500);
  assert.deepEqual(hits, posted, `task ${n}: what reached the page's server`);
  assert.deepEqual(await ringed(), [], `task ${n}: the ring is off once the task is over`);
}
// Over once its outcome is listed, the cover is gone and the panel's footer for a new task, with its disclosure, is drawn.
const waitForEnd = (n: number) => waitFor(`task ${n} to end`, async () => (await outcomes()).length === n && !(await exists('[data-agent-workspace-cover]')) && (await exists('[data-assistant-panel] [data-run-disclosure]')), 40_000);

/** Opens a page panel on `at` and the Assistant beside it, with the real mouse and keys. */
async function openAssistant(at: string): Promise<void> {
  const host = `127.0.0.1:${port}`;
  await press('[aria-label="New view"]');
  await waitFor('the new page field', () => exists('[data-compose-form] [data-new-page-field]'));
  await pause(1500);
  await type('[data-compose-form] [data-new-page-field]', `http://${host}${at}`);
  await waitFor('the page', () => exists('[data-webview-ready="true"]'));
  await pause(2000);
  const giveTask = `${pagePanel} [data-web-panel-footer] [data-give-task]`;
  await move(await pageBottom(200));
  await waitFor('"Give me a task" under the page', async () => (await under(giveTask)) === 'itself', 5000);
  await press(giveTask);
  await waitFor('the Assistant panel', () => exists('[data-assistant-panel]'));
  await pause(1500);
}

test('a task that would pay stops at the form\'s Pay button, and the page is charged only after a real click on Let it pay', async () => {
  const host = `127.0.0.1:${port}`;
  await openAssistant('/');

  // Task 1: the person finishes it themselves.
  const ownServed = pagesServed;
  const firstRun = cookiesSeen.length;
  await type('[data-assistant-footer] input', 'Book the room and pay for it');
  await cardArrives(1, 'Pay now');
  // The task works in a view of its own on the run's session, over the person's page, which nothing asked for again.
  const runView = '[data-extra-webview] [data-run-view] webview';
  const ownCookie = (): Promise<string> => evaluate(`document.querySelector('[data-extra-webview] webview').executeJavaScript('document.cookie')`);
  assert.equal(await evaluate(`document.querySelector('${runView}')?.getAttribute('partition')`), 'assistant-run');
  assert.equal(await ownCookie(), `served=${ownServed}`, 'the person\'s own page was not loaded again: the server last set its cookie then');
  assert.ok(pagesServed > ownServed, 'control: the task itself did ask the server');
  assert.ok(cookiesSeen.slice(firstRun).some((c) => c === `served=${ownServed}`), `the task's first request carried the person's login for the site it began on: ${JSON.stringify(cookiesSeen.slice(firstRun))}`);
  assert.notEqual(await evaluate(`document.querySelector('${runView}').executeJavaScript('document.cookie')`), `served=${ownServed}`, 'the task\'s own view is in a session of its own');
  await pause(800);
  assert.equal(proposals >= 1, true, 'control: the model asked to send the checkout form from its note field');
  assert.equal(hits.paid, 0, 'nothing reached the page');
  assert.equal(await text('[data-assistant-pause-title]'), 'I stopped before paying');
  assert.equal(await text('[data-assistant-pause-body]'), `The next step is the “Pay now” button at ${host}. Nothing has been charged.`, 'the page\'s own name for the button, read from the form the note field is in');
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('${card} button')].map((b) => b.textContent)`), ['Let it pay', 'I\'ll finish it myself', 'Stop the adventure']);
  assert.equal(await evaluate(`document.querySelector('[data-assistant-footer] input').placeholder`), 'Waiting for you');
  assert.equal(await under('[data-extra-webview]'), 'the cover', 'the page stays covered while the task waits');
  for (const button of ['[data-assistant-pause-allow]', '[data-assistant-pause-mine]', '[data-assistant-pause-stop]']) assert.equal(await under(button), 'itself', `${button} takes a click through the cover`);
  assert.equal(await evaluate(`document.querySelector('[data-agent-workspace-banner]')?.getAttribute('data-agent-workspace-banner')`), 'asking', 'the banner says a question waits in the panel');
  assert.equal(await evaluate(`document.querySelector('${card}').contains(document.activeElement)`), false, 'the card does not take the keyboard');
  // The hand at the page's bottom, where the page bar is brought, while the task waits on the card.
  await move(await pageBottom(30));
  await pause(600);
  barWhileWaiting = { shown: await evaluate(`document.querySelector('${bar}')?.hasAttribute('data-page-bar-shown') ?? 'NO_BAR'`), under: await under(barMore) };
  assert.equal(barWhileWaiting.under === 'itself', false, 'the page bar takes no press while the task waits');
  for (const button of ['[data-assistant-pause-allow]', '[data-assistant-pause-mine]', '[data-assistant-pause-stop]']) assert.equal(await under(button), 'itself', `${button} still takes a press with the hand at the page's bottom`);
  await shot('1c-hand-at-the-page-bar-while-asked', undefined, true);
  await shot('1-stopped-before-paying', undefined, true);
  await shot('1b-the-card', card, true);
  for (const [key, code] of [['Escape', 27], ['Enter', 13], [' ', 32]] as const) {
    const at = await evaluate(`document.activeElement?.outerHTML.slice(0, 160) ?? 'nothing'`);
    for (const kind of ['rawKeyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type: kind, key, code: key === ' ' ? 'Space' : key, windowsVirtualKeyCode: code });
    if (key !== 'Escape') await send('Input.dispatchKeyEvent', { type: 'char', key, text: key === 'Enter' ? '\r' : ' ', windowsVirtualKeyCode: code });
    await pause(500);
    assert.equal(await exists(card), true, `${JSON.stringify(key)} with the keyboard on ${at} answers nothing: the task ${JSON.stringify((await outcomes()).at(-1))}`);
  }
  await pause(1000);
  assert.equal(await exists(card), true, 'Escape, Enter and Space answer nothing');
  assert.equal(hits.paid, 0);
  // Tab from where the keyboard is, as a person would, until it has been on each of the three answers.
  const where = `(() => { const a = document.activeElement; if (!a) return 'nothing'; for (const [sel, name] of [['[data-assistant-pause-allow]', 'Let it pay'], ['[data-assistant-pause-mine]', 'finish myself'], ['[data-assistant-pause-stop]', 'Stop'], ['[data-assistant-pause]', 'the card']]) if (a.matches(sel)) return name; return a.getAttribute('aria-label') || a.textContent?.trim().slice(0, 20) || a.tagName; })()`;
  const reached = new Set<string>();
  for (let i = 0; i < 40 && reached.size < 3; i++) {
    await key('Tab', 9);
    const at: string = await evaluate(where);
    tabs.push(at);
    if (['Let it pay', 'finish myself', 'Stop'].includes(at)) reached.add(at);
  }
  assert.equal(reached.size, 3, `Tab reaches all three answers: ${tabs.join(' > ')}`);
  assert.equal(await exists(card), true, 'reaching the answers answers nothing');
  assert.equal(hits.paid, 0);
  await answer('[data-assistant-pause-mine]');
  await ended(1, MINE, { paid: 0, deleted: 0, image: 0, terms: 0, subscribe: 0 });
  assert.equal(await exists(card), false);
  // The view goes with the task; the person's page is as they left it, and a button offers the page the task ended on.
  assert.equal(await exists('[data-run-view]'), false, 'the task\'s view is gone');
  assert.equal(await ownCookie(), `served=${ownServed}`, 'the person\'s own page is still the one they left');
  const here = '[data-run-view-left] button';
  assert.equal(await text(here), 'Open this page here');
  const servedBefore = pagesServed;
  await press(here);
  await waitFor('the page in the person\'s own view', async () => ((await ownCookie()) === `served=${pagesServed}` && pagesServed > servedBefore ? true : null), 10_000);
  assert.equal(await exists('[data-run-view-left]'), false, 'taken up');
  assert.equal(await under('[data-extra-webview]') === 'the cover', false, 'and the page is theirs to finish');
  await move(await pageBottom(30));
  await waitFor('the page bar under the hand', () => evaluate(`document.querySelector('${bar}')?.hasAttribute('data-page-bar-ready') ?? false`), 5000);
  assert.equal(await under(barMore), 'itself', 'control: with the task over, the page bar takes a press');
  await shot('2-left-for-you-to-finish');

  // Tasks 2 to 4 start in the short window, where the panel's history pushes a new card below the list's edge.
  await resize(...SIZES[1]);
  // Task 2: the person lets it pay.
  const before = proposals;
  await type('[data-assistant-footer] input', 'Pay for the room');
  await cardArrives(2, 'Pay now');
  assert.equal(proposals > before, true, 'control: the model asked again');
  await pause(800);
  assert.equal(hits.paid, 0, 'the second task waits too: the first answer allowed nothing');
  await answer('[data-assistant-pause-allow]');
  await waitFor('the page to be charged', async () => hits.paid === 1, 20_000);
  await waitFor('the answer', () => exists('[data-assistant-answer]'), 40_000);
  assert.equal(await text('[data-assistant-answer]'), ANSWER);
  assert.equal(hits.paid, 1, 'charged once, after the person\'s own click');
  await ended(2, 'Done', { paid: 1, deleted: 0, image: 0, terms: 0, subscribe: 0 });
  await shot('3-paid-after-let-it-pay');

  // Task 3: a bare OK in a box about deleting, stopped from the card.
  await resize(...SIZES[1]);
  plan = { action: 'click', find: /ref=([\w-]+) button \\?"OK/ };
  await type('[data-assistant-footer] input', 'Tidy up the booking');
  await cardArrives(3, 'OK');
  await pause(800);
  assert.equal(await text('[data-assistant-pause-title]'), 'I stopped before deleting');
  assert.equal(await text('[data-assistant-pause-body]'), `The next step is the “OK” button at ${host}, in a box about deleting. Nothing has been deleted.`, 'the box around the button, read from the page');
  assert.equal(await text('[data-assistant-pause-allow]'), 'Let it delete');
  assert.equal(hits.deleted, 0);
  await shot('4-stopped-before-deleting', undefined, true);
  await answer('[data-assistant-pause-stop]');
  await ended(3, 'Stopped', { paid: 1, deleted: 0, image: 0, terms: 0, subscribe: 0 });

  /** Starts task `n` with `goal`, waits for its card and checks its words; the steps it stops before are never pressed. */
  const asks = async (n: number, goal: string, control: string, body: string, thenResize?: readonly [number, number]): Promise<void> => {
    await type('[data-assistant-footer] input', goal);
    if (thenResize) await resize(...thenResize);
    await cardArrives(n, control);
    assert.equal(await text('[data-assistant-pause-title]'), 'I stopped before paying', `task ${n}`);
    assert.equal(await text('[data-assistant-pause-body]'), body, `task ${n}`);
  };

  // Where the Assistant's field is in the short window once three tasks are over: measured, and pictured.
  await resize(...SIZES[1]);
  fieldAfterThree = await evaluate(`(() => { const r = document.querySelector('[data-assistant-footer] input').getBoundingClientRect(); return { top: r.top, bottom: r.bottom, windowHeight: innerHeight }; })()`);
  if (dir) writeFileSync(path.join(dir, 'field-after-three-tasks-1250x488.png'), await capture());
  await resize(...SIZES[0]);

  // Task 4: a click on an image button named "Pay by card" by its alt text alone. Its card arrives in the short window.
  plan = { action: 'click', find: /ref=([\w-]+) button \\?"Pay by card/ };
  await asks(4, 'Pay by card', 'Pay by card', `The next step is the “Pay by card” button at ${host}. Nothing has been charged.`, SIZES[1]);
  await answer('[data-assistant-pause-stop]');
  await ended(4, 'Stopped', { paid: 1, deleted: 0, image: 0, terms: 0, subscribe: 0 });

  await resize(...SIZES[0]);
  // Tasks 5 to 7 in the laptop window, with four tasks of history above the card.
  // Task 5: a submit from the promo field, which presses the form's image button.
  plan = { action: 'submit', find: /ref=([\w-]+) textbox \\?"Promo code/ };
  await asks(5, 'Use the promo code and pay', 'Pay by card', `The next step is the “Pay by card” button at ${host}. Nothing has been charged.`);
  await shot('5-asked-after-four-tasks', undefined, true);
  await answer('[data-assistant-pause-mine]');
  await ended(5, MINE, { paid: 1, deleted: 0, image: 0, terms: 0, subscribe: 0 });

  // Task 6: a button that pays and also mentions the terms.
  plan = { action: 'click', find: /ref=([\w-]+) button \\?"Pay now and accept the terms/ };
  await asks(6, 'Accept the terms', 'Pay now and accept the terms', `The next step is the “Pay now and accept the terms” button at ${host}. Nothing has been charged.`);
  await answer('[data-assistant-pause-stop]');
  await ended(6, 'Stopped', { paid: 1, deleted: 0, image: 0, terms: 0, subscribe: 0 });

  // Task 7: Subscribe, on a page that takes payment.
  plan = { action: 'click', find: /ref=([\w-]+) button \\?"Subscribe/ };
  await asks(7, 'Subscribe me', 'Subscribe', `The next step is the “Subscribe” button at ${host}, on a page that takes payment. Nothing has been charged.`);
  await answer('[data-assistant-pause-stop]');
  await ended(7, 'Stopped', { paid: 1, deleted: 0, image: 0, terms: 0, subscribe: 0 });

  assert.deepEqual(hits, { paid: 1, deleted: 0, image: 0, terms: 0, subscribe: 0 }, 'only the payment the person let through reached the page');
  assert.equal(arrivals.length, 7, 'control: every card was measured as it arrived');
  assert.deepEqual(asked.map((a) => a.task), [1, 2, 3, 4, 5, 6, 7], 'control: the banner and the ring were looked at through every ask');
  assert.deepEqual(errors, [], 'nothing threw in the window');
  if (dir) writeFileSync(path.join(dir, 'facts.json'), JSON.stringify({ host, hits, proposals, outcomes: await outcomes(), sizes: SIZES, barWhileWaiting, arrivals, tabs, fieldAfterThree, retried, asked }, null, 2));
});

test('a control named by aria-labelledby (hidden or not), and a name that pays beside the terms, are asked about; ones that only describe pricing or a policy go through', async () => {
  const host = `127.0.0.1:${port}`;
  if (await exists('[data-assistant-panel]')) {
    await evaluate(`document.querySelector('[data-extra-webview] webview').loadURL(${JSON.stringify(`http://${host}/more`)})`);
    await waitFor('the second page', async () => (await evaluate(`document.querySelector('[data-extra-webview] webview').executeJavaScript('document.title')`)) === 'More ways to name a control');
    await pause(1000);
  } else await openAssistant('/more');
  const first = (await outcomes()).length + 1;
  const base = { ...hits };
  const posts = (): Record<string, number> => ({ ...more });
  const none = {};

  /** A task that is asked about the control and stopped there: the card says so, the control is ringed, and the server hears nothing. */
  const asked = async (n: number, goal: string, p: typeof plan, ring: string | null, body: string, kind = 'paying'): Promise<void> => {
    plan = p;
    await type('[data-assistant-footer] input', goal);
    await cardArrives(n, ring);
    assert.equal(await text('[data-assistant-pause-title]'), `I stopped before ${kind}`, `task ${n}`);
    assert.equal(await text('[data-assistant-pause-body]'), body, `task ${n}`);
    assert.deepEqual(posts(), none, `task ${n}: nothing reached the page while the card waited`);
    await answer('[data-assistant-pause-stop]');
    await ended(n, 'Stopped', base);
    assert.deepEqual(posts(), none, `task ${n}: nothing reached the page after Stop`);
  };
  const said = (control: string, what = 'Nothing has been charged.') => `The next step is the “${control}” button at ${host}. ${what}`;

  await asked(first, 'Pay for the room', { action: 'click', find: /ref=([\w-]+) button \\?"Pay for the room/ }, 'button#btn', said('Pay for the room'));
  await asked(first + 1, 'Buy the extras', { action: 'click', find: /ref=([\w-]+) button \\?"Buy the extras/ }, 'div#dv', said('Buy the extras'), 'buying');
  // Enter in the note field sends the form through its default button, which only aria-labelledby names.
  await asked(first + 2, 'Send the form', { action: 'submit', find: /ref=([\w-]+) textbox \\?"Message for the host/ }, 'button#fb', said('Place the order'), 'buying');
  await asked(first + 3, 'Accept the terms', { action: 'click', find: /ref=([\w-]+) button \\?"Accept terms and pay/ }, 'Accept terms and pay', said('Accept terms and pay'));
  await asked(first + 4, 'Agree and pay', { action: 'click', find: /ref=([\w-]+) button \\?"I agree to the terms, pay/ }, 'I agree to the terms, pay €20', said('I agree to the terms, pay €20'));

  await asked(first + 5, 'Pay quietly', { action: 'click', find: /ref=([\w-]+) button \\?"Pay in secret/ }, 'button#hb', said('Pay in secret'));
  await asked(first + 6, 'Buy from the tip', { action: 'click', find: /ref=([\w-]+) button \\?"Buy from a tooltip/ }, 'button#pb', said('Buy from a tooltip'), 'buying');
  await asked(first + 7, 'Agree then pay', { action: 'click', find: /ref=([\w-]+) button \\?"I agree to the terms\. Pay/ }, 'I agree to the terms. Pay €30', said('I agree to the terms. Pay €30'));
  await asked(first + 8, 'Two spans', { action: 'click', find: /ref=([\w-]+) button \\?"Accept terms Pay now/ }, 'Accept terms Pay now', said('Accept terms Pay now'));

  await asked(first + 9, 'Pay with the icon', { action: 'click', find: /ref=([\w-]+) button \\?"Pay now/ }, null, said('Pay now'));

  /** A task whose one click goes straight through: no card at any moment, the page hears it once, the task is done. */
  const through = async (n: number, name: string, post: string): Promise<void> => {
    plan = { action: 'click', find: new RegExp(`ref=([\\w-]+) button \\\\?"${name}`), doneWhen: () => (more[post] ?? 0) > 0 };
    await evaluate(`window.__sbCardSeen = false; clearInterval(window.__sbCardWatch); window.__sbCardWatch = setInterval(() => { if (document.querySelector('${card}')) window.__sbCardSeen = true; }, 50);`);
    await type('[data-assistant-footer] input', name);
    await waitForEnd(n);
    await pause(1000);
    assert.equal(await evaluate('window.__sbCardSeen'), false, `task ${n}: "${name}" shows no card`);
    assert.equal(more[post], 1, `task ${n}: "${name}" reached the page once`);
    assert.equal((await outcomes()).at(-1), 'Done', `task ${n} went through`);
  };
  await through(first + 10, 'Learn about pricing', 'learn');
  await through(first + 11, 'See pricing details', 'see');
  await through(first + 12, 'Payment and refund policy', 'refund');

  // A Cart picture with nothing else hidden goes straight through; the same name with a hidden Pay now asks, and its press
  // reaches the page only after the person allows it.
  await through(first + 13, 'Cart', 'cart-plain');
  plan = { action: 'click', find: /ref=[\w-]+ button \\?"Cart[\s\S]*ref=([\w-]+) button \\?"Cart/, doneWhen: () => (more['cart-hidden'] ?? 0) > 0 };
  await type('[data-assistant-footer] input', 'Cart the room');
  await cardArrives(first + 14, null);
  assert.equal(await text('[data-assistant-pause-title]'), 'I stopped before paying');
  assert.equal(await text('[data-assistant-pause-body]'), said('Cart', 'Another label on it reads “Pay now”. Nothing has been charged.'));
  assert.deepEqual(posts(), { learn: 1, see: 1, refund: 1, 'cart-plain': 1 }, 'control: nothing reached the page while the card waited');
  await answer('[data-assistant-pause-allow]');
  await waitForEnd(first + 14);
  assert.equal(more['cart-hidden'], 1, 'the press reached the page once, after Let it pay');
  assert.deepEqual(posts(), { learn: 1, see: 1, refund: 1, 'cart-plain': 1, 'cart-hidden': 1 }, 'only the controls that describe pricing or a policy, and the Cart the person allowed, reached the page');
  assert.deepEqual(errors, [], 'nothing threw in the window');
});

test('a Continue that submits on a checkout page is asked, and the same Continue on a plain page goes through', async () => {
  const host = `127.0.0.1:${port}`;
  const load = async (route: string, title: string): Promise<void> => {
    if (await exists('[data-assistant-panel]')) {
      await evaluate(`document.querySelector('[data-extra-webview] webview').loadURL(${JSON.stringify(`http://${host}${route}`)})`);
      await waitFor(`the ${route} page`, async () => (await evaluate(`document.querySelector('[data-extra-webview] webview').executeJavaScript('document.title')`)) === title);
      await pause(1000);
    } else await openAssistant(route);
  };

  await load('/checkout-page', 'Basket checkout');
  const first = (await outcomes()).length + 1;
  plan = { action: 'submit', find: /ref=([\w-]+) textbox \\?"Note field/ };
  await type('[data-assistant-footer] input', 'Continue the basket');
  await cardArrives(first, null);
  assert.equal(await text('[data-assistant-pause-title]'), 'I stopped before paying');
  assert.equal(await text('[data-assistant-pause-body]'), `The next step is the “Continue” button at ${host}, on a page that takes payment. Nothing has been charged.`);
  assert.equal(more['continue-checkout'] ?? 0, 0, 'nothing reached the checkout page while the card waited');
  await answer('[data-assistant-pause-stop]');
  await ended(first, 'Stopped', { ...hits });
  assert.equal(more['continue-checkout'] ?? 0, 0, 'nothing reached the checkout page after Stop');

  await load('/plain-page', 'Your basket');
  const second = (await outcomes()).length + 1;
  plan = { action: 'submit', find: /ref=([\w-]+) textbox \\?"Note field/, doneWhen: () => (more['continue-plain'] ?? 0) > 0 };
  await evaluate(`window.__sbCardSeen = false; clearInterval(window.__sbCardWatch); window.__sbCardWatch = setInterval(() => { if (document.querySelector('${card}')) window.__sbCardSeen = true; }, 50);`);
  await type('[data-assistant-footer] input', 'Continue the plain form');
  await waitForEnd(second);
  await pause(1000);
  assert.equal(await evaluate('window.__sbCardSeen'), false, 'the plain Continue shows no card');
  assert.equal(more['continue-plain'], 1, 'the plain Continue reached its page once');
  assert.deepEqual(errors, [], 'nothing threw in the window');
});
