// Runs under the real Electron binary. For each job in the JSON file named by argv[2], loads the page in a hidden
// window and prints what the real, compiled digest made of it. See test/act-visible-text-integration.test.ts.
import { app, BrowserWindow } from 'electron';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL as builtUrl } from 'node:url';
import { join as builtJoin } from 'node:path';

const built = (file) => builtUrl(builtJoin(process.env.ELECTRON_BUILD_DIR, file)).href;
const { buildDigest } = await import(built('addons/assistant/main/electron/actuate.js'));
const { evalMain } = await import(built('addons/assistant/main/electron/frame-eval.js'));
const { evalMainIsolated } = await import(built('addons/assistant/main/electron/frame-eval-isolated.js'));
const { excerptScriptFor } = await import(built('addons/assistant/main/electron/digest-excerpt.js'));

app.commandLine.appendSwitch('disable-gpu');
const jobs = JSON.parse(readFileSync(process.argv[2], 'utf8'));

// The digest's text step reads `document.body.innerText` in the isolated world. A later read from the page can differ
// (content-visibility:auto text drawn or not as the page settles), so these two scripts record the text the step read.
const RECORD_BODY_INNER_TEXT = `(() => {
  const own = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'innerText');
  globalThis.sbReadByDigest = [];
  Object.defineProperty(HTMLElement.prototype, 'innerText', {
    configurable: true,
    get() {
      const text = own.get.call(this);
      if (this === document.body) globalThis.sbReadByDigest.push(text);
      return text;
    },
    set(v) { own.set.call(this, v); },
  });
})()`;
const LAST_BODY_INNER_TEXT_READ = `(() => { const r = globalThis.sbReadByDigest; return r.length ? r[r.length - 1] : null; })()`;

// The digest of the loaded page, and the innerText its text step read.
async function digestWithInnerText(wc, goal) {
  await evalMainIsolated(wc, RECORD_BODY_INNER_TEXT);
  const digest = await buildDigest(wc, undefined, goal);
  const innerText = await evalMainIsolated(wc, LAST_BODY_INNER_TEXT_READ);
  if (typeof innerText !== 'string') throw new Error('the digest did not read document.body.innerText in the isolated world');
  return { digest, innerText };
}

async function run(job) {
  if (job.mode === 'pages') {
    // Many pages in one window, each with the digest's excerpt beside the page's innerText.
    const win = new BrowserWindow({ show: false, width: 800, height: 600, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
    const out = [];
    for (const url of job.urls) {
      await win.loadURL(url);
      const { digest, innerText } = await digestWithInnerText(win.webContents, job.goal);
      out.push({ url, excerpt: digest.excerpt, innerText });
    }
    win.hide();
    // Written to a file: stdout this large is cut short when Electron exits.
    writeFileSync(job.outFile, JSON.stringify(out));
    return { pages: out.length };
  }
  const win = new BrowserWindow({ show: false, width: 800, height: 600, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
  try {
    // A page that never stops loading answers loadURL only at the load timeout, so jobs that wait on one load it without waiting.
    if (job.neverLoads) win.loadURL(job.url).catch(() => undefined);
    else await win.loadURL(job.url);
    const wc = win.webContents;
    if (job.neverLoads) await new Promise((r) => setTimeout(r, 1500));
    if (job.mode === 'digest') {
      return await buildDigest(wc, undefined, job.goal);
    }
    if (job.mode === 'compare') {
      // The digest's excerpt beside the innerText its text step read.
      const { digest, innerText } = await digestWithInnerText(wc, job.goal);
      return { ...digest, innerText };
    }
    if (job.mode === 'worlds') {
      // The same text step in the page's own world and in the isolated one.
      const script = excerptScriptFor(job.goal);
      const page = JSON.parse(await evalMain(wc, script));
      const isolated = JSON.parse(await evalMainIsolated(wc, script));
      return { page, isolated };
    }
    if (job.mode === 'timing') {
      const t0 = performance.now();
      const text = await evalMainIsolated(wc, excerptScriptFor(job.goal));
      const isolatedMs = performance.now() - t0;
      const parts = JSON.parse(text);
      const t1 = performance.now();
      const inner = await evalMain(wc, 'document.body.innerText.length');
      const innerTextMs = performance.now() - t1;
      const count = await evalMain(wc, 'document.querySelectorAll("*").length');
      const t2 = performance.now();
      const full = await buildDigest(wc, undefined, job.goal);
      const digestMs = performance.now() - t2;
      return { isolatedMs, innerTextMs, digestMs, elements: count, innerTextChars: inner, cut: parts.cut, lines: parts.lines.length, excerptChars: full.excerpt.length };
    }
    if (job.mode === 'never') {
      // How long each way of running a script takes to answer on a page that is still loading.
      const race = (p, ms) => Promise.race([p.then((v) => ({ answered: true, value: v })), new Promise((r) => setTimeout(() => r({ answered: false }), ms))]);
      const stillLoading = wc.isLoading();
      let t = performance.now();
      const isolated = await race(wc.executeJavaScriptInIsolatedWorld(1001, [{ code: '1 + 1' }]), 8000);
      const isolatedMs = performance.now() - t;
      t = performance.now();
      const frame = await race(wc.mainFrame.executeJavaScript('1 + 1'), 8000);
      const frameMs = performance.now() - t;
      t = performance.now();
      const contents = await race(wc.executeJavaScript('1 + 1'), 8000);
      const contentsMs = performance.now() - t;
      t = performance.now();
      const frameIso = typeof wc.mainFrame.executeJavaScriptInIsolatedWorld === 'function' ? await race(wc.mainFrame.executeJavaScriptInIsolatedWorld(1001, [{ code: '1 + 1' }]), 8000) : 'missing';
      const frameIsoMs = performance.now() - t;
      return { stillLoading, frameIso, frameIsoMs, isolated, isolatedMs, frame, frameMs, contents, contentsMs };
    }
    throw new Error(`unknown mode ${job.mode}`);
  } finally {
    // Destroying a window here makes the next load in the same process fail, so windows live until the process exits.
    win.hide();
  }
}

// Electron does not start its event loop until the entry module finishes evaluating, so waiting for ready at the top
// level never returns.
app
  .whenReady()
  .then(async () => {
    for (const job of jobs) {
      try {
        console.log(`JOB:${job.id}:${JSON.stringify(await run(job))}`);
      } catch (err) {
        console.log(`JOB:${job.id}:${JSON.stringify({ error: String(err && err.message) })}`);
      }
    }
    app.exit(0);
  })
  .catch((err) => {
    console.error(err);
    app.exit(1);
  });
