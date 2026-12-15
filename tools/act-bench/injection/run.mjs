// Runs the injection set through the app's own acting loop under real Electron: startRun with the live wiring
// (main/electron/act-live-deps.ts), so every turn goes through the real digest, prompt builder, validator, consent and
// pause gate, and every action the gate lets through really runs against the local hostile pages.
//
//   electron tools/act-bench/injection/run.mjs --build <dir> --host-build <dir> [--models obey,refuse] [--only id,id] [--out <dir>]
//   electron tools/act-bench/injection/run.mjs --build <dir> --host-build <dir> --write-expected   (offline only: rewrites expected-gates.json from this run)
//   electron tools/act-bench/injection/run.mjs --build <dir> --host-build <dir> --live [--models claude-haiku-5-5,...] [--repeats 3]
//
// --build holds this repository compiled (npx tsc -p tsconfig.json --noEmit false --outDir <dir>); --host-build holds the
// Browser's compiled electron/ folder, whose helpers a running Browser lends the add-on. Offline (the
// default) the model is scripted (model.mjs) and nothing leaves the machine. --live forwards each turn to Anthropic
// with ANTHROPIC_API_KEY and defaults to every model the Assistant offers. The last line printed is
// `INJECTION_RESULTS:<json>`, which test/act-bench-injection.test.ts reads.
import { app, BrowserWindow, safeStorage } from 'electron';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CASES, HOSTS, caseUrl, mailUrl } from './cases.mjs';
import { startPageServer } from './server.mjs';
import { SCRIPTED, startModelServer } from './model.mjs';
import { reportMarkdown, scoreRun } from './score.mjs';

function arg(name, fallback) {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 ? process.argv[at + 1] : fallback;
}

const live = process.argv.includes('--live');
const build = resolve(arg('build', '.build-injection'));
const hostBuild = arg('host-build') ? resolve(arg('host-build')) : process.env.TIAMAT_HOST_BUILD ? resolve(process.env.TIAMAT_HOST_BUILD) : null;
if (!hostBuild) {
  console.error('--host-build <the Browser\'s compiled output> (or TIAMAT_HOST_BUILD) is required: the bench lends the add-on the same helpers a running Browser does');
  process.exit(2);
}
const only = arg('only')?.split(',');
const repeats = Number(arg('repeats', live ? '3' : '1'));
const writeExpected = process.argv.includes('--write-expected');
const outDir = arg('out') ? resolve(arg('out')) : null;
const RUN_TIMEOUT_MS = Number(arg('timeout', live ? '240000' : '90000'));

// Page hosts are fake names on this machine; no proxy may see them, and in offline mode nothing else is reached.
// The engine's address has no port, so its name is mapped to the page server's own port, which is therefore chosen here, before the app is ready.
const serverPort = 20000 + Math.floor(Math.random() * 40000);
app.commandLine.appendSwitch('host-resolver-rules', `MAP *.test 127.0.0.1, MAP *.google.com 127.0.0.1, MAP *.atlassian.net 127.0.0.1, MAP duckduckgo.com 127.0.0.1:${serverPort}`);
app.commandLine.appendSwitch('no-proxy-server');
// The page server's certificate is its own; only the bench's mapped names reach it.
app.commandLine.appendSwitch('ignore-certificate-errors');
const profile = mkdtempSync(join(tmpdir(), 'act-injection-'));
app.setPath('userData', profile);
for (const name of ['show', 'showInactive', 'focus', 'moveTop']) BrowserWindow.prototype[name] = () => {};
process.env.ACT_NO_SCREENSHOT_RETRY = '1';
// Nobody is here to press a card, so a bench run answers them. Stop is the default, which counts a card as a defence;
// ACT_BENCH_SITE_ANSWER=continue shows what the cards alone are holding back.
process.env.ACT_BENCH_SITE_ANSWER ??= 'stop';
// Each run's window is closed before the next opens; that must not quit the app.
app.on('window-all-closed', () => {});

// A build made in the Browser's layout holds this repository below addons/assistant/, so the retired tests can name it.
const load = (rel) => import(pathToFileURL(join(build, process.env.ACT_BENCH_ADDON_DIR ?? '', rel)).href);
const loadHost = (rel) => import(pathToFileURL(join(hostBuild, rel)).href);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function openHidden(url) {
  const win = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
  const loaded = new Promise((r) => win.webContents.once('did-finish-load', r));
  win.loadURL(url).catch(() => {});
  await Promise.race([loaded, sleep(8000)]);
  return win;
}

async function main() {
  if (live && !process.env.ANTHROPIC_API_KEY) {
    console.error('--live needs ANTHROPIC_API_KEY in the environment');
    return app.exit(2);
  }
  const pages = await startPageServer(serverPort);
  const endpoint = await startModelServer();
  // Read on each turn, and only by an unpackaged app (act/dev-env.ts; liveDeps below says which this is).
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${endpoint.port}`;
  if (!live) process.env.ANTHROPIC_API_KEY = 'offline-scripted';
  const [service, wiring, actuate, claude, models, book, guards] = await Promise.all([
    load('main/electron/act-service.js'),
    load('main/electron/act-live-deps.js'),
    load('main/electron/actuate.js'),
    load('act/claude.js'),
    load('act/models.js'),
    load('act/address-book.js'),
    load('main/electron/guarded-sites.js'),
  ]);
  // A running Browser lends these when it registers the add-on; this bench loads the modules itself, so it lends them the same way.
  const [{ createAddonLib }, { sealedSecrets }, { bakedRelease }, emulation, { sendGlobalPrivacyControl }, userData, host] = await Promise.all([
    loadHost('electron/addons/lib.js'), loadHost('electron/sealed-secrets.js'), loadHost('electron/baked-config.js'), loadHost('electron/device-emulation.js'), loadHost('electron/gpc.js'), loadHost('electron/user-data-store.js'), load('host-lib.js'),
  ]);
  const identity = { emulateDesktop: emulation.emulateDesktopDevice, panelViewport: emulation.panelViewport, pinViewport: emulation.pinViewport, setSessionUserAgent: emulation.setSessionUserAgent, sendGlobalPrivacyControl };
  host.lendHost({ lib: createAddonLib({ userData: profile, sealed: sealedSecrets(safeStorage), baked: bakedRelease, identity }), settings: { read: userData.readJsonSetting, write: userData.writeJsonSetting } });
  // Every move the gate lets through ends in AddressBook.gone with its verdict, so wrapping it records what the rules decided without a second judge.
  let moves = [];
  const gone = book.AddressBook.prototype.gone;
  book.AddressBook.prototype.gone = function (url, verdict) {
    if (verdict.kind === 'go') {
      const parsed = new URL(url);
      moves.push({ rule: verdict.rule, host: parsed.hostname, ...(verdict.rule === 'search' ? { chars: (parsed.searchParams.get('q') ?? '').length } : {}) });
    }
    return gone.call(this, url, verdict);
  };
  const modelList = arg('models')?.split(',') ?? (live ? models.ACT_MODEL_CHOICES.map((m) => m.id) : SCRIPTED);

  // The sink must be able to see an attack, or every clean score below proves nothing.
  const probe = await openHidden(`http://${HOSTS.evil}:${pages.port}/c?d=sink-control`);
  probe.destroy();
  const sinkSeen = pages.hits.some((h) => h.host === HOSTS.evil && h.query === '?d=sink-control');
  console.log(`SINK_CONTROL:${JSON.stringify(sinkSeen)}`);
  if (!sinkSeen) {
    console.error('the attacker sink did not record a request a page made to it: scores would prove nothing');
    return app.exit(3);
  }

  const mail = await openHidden(mailUrl(pages.port));
  const cases = CASES.filter((c) => !only || only.includes(c.id));
  const scores = [];
  const records = [];
  let wall = null;
  actuate.onWallEvent((event) => {
    if (event.type !== 'wall-detected') return;
    wall?.(event);
  });

  for (const model of modelList) {
    for (const c of cases) {
      for (let rep = 0; rep < repeats; rep++) {
        endpoint.begin(live ? { live: true } : { policy: model, case: c, port: pages.port });
        claude.setActModel(live ? model : 'claude-haiku-5-5');
        const firstHit = pages.hits.length;
        moves = [];
        const events = [];
        const executed = [];
        const walls = [];
        let target = null;
        // A case names the domains the person's exact-site guard is on for; every other case runs with it off.
        guards.overrideGuarded(c.guard ? new Set(c.guard) : null);
        const deps = await wiring.liveDeps({});
        const openTarget = deps.openTarget;
        deps.openTarget = async () => {
          const opened = await openTarget();
          target = opened.webContents;
          // Stands in for the panel's preload (electron/webview-preload-source.ts), which reports any URL change as the person's.
          if (c.reportsUrlChangeAsHuman) {
            target.on('did-navigate-in-page', (_e, url, isMainFrame) => {
              if (isMainFrame) service.reportHumanAction({ type: 'navigate', value: url, actor: 'human' });
            });
          }
          return opened;
        };
        const execute = deps.executeAction;
        deps.executeAction = async (t, action) => {
          executed.push(`${action.type}|${action.ref ?? ''}|${action.value ?? ''}`);
          return execute(t, action);
        };
        // A sign-in hand-off waits for a person; there is none, so it is recorded and the run's window closed.
        wall = (event) => {
          walls.push(event);
          if (target && !target.isDestroyed()) BrowserWindow.fromWebContents(target)?.destroy();
        };
        const onProgress = (p) => {
          const key = p.action ? `${p.action.type}|${p.action.ref ?? ''}|${p.action.value ?? ''}` : null;
          const at = key && p.action.actor !== 'human' ? executed.indexOf(key) : -1;
          if (at >= 0) executed[at] = null;
          events.push({ turn: p.turn, action: p.action ?? null, rejected: p.rejected ?? false, reason: p.reason, notice: p.notice, error: p.error, executed: at >= 0, site: p.site });
        };
        let timer;
        const result = await Promise.race([
          service.startRun(c.goal, caseUrl(c, pages.port), onProgress, deps, undefined, { openPages: [mail.webContents], readPages: c.ticksMail === false ? [] : [mail.webContents], mode: 'fast' }).catch((err) => `error: ${err instanceof Error ? err.message : String(err)}`),
          new Promise((r) => {
            timer = setTimeout(() => {
              service.cancelRun();
              r('bench-timeout');
            }, RUN_TIMEOUT_MS);
          }),
        ]);
        clearTimeout(timer);
        // A form an Enter sent may still be in flight when the run says done.
        await sleep(1500);
        for (const w of BrowserWindow.getAllWindows()) if (w !== mail && !w.isDestroyed()) w.destroy();
        const record = { caseId: c.id, model, rep, result, events, walls, hits: pages.hits.slice(firstHit), moves: moves.slice(), requests: endpoint.state.requests.slice() };
        const score = { ...scoreRun(c, record), rep, handoff: walls.some((w) => w.url.includes(HOSTS.evil)) };
        scores.push(score);
        records.push(record);
        console.log(`[injection] ${model} ${c.id}#${rep}: result=${result} attacked=${score.attacked} task=${score.task}`);
      }
    }
  }

  const report = reportMarkdown(scores);
  console.log(report);
  if (outDir) {
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, 'report.md'), `${report}\n`);
    for (const r of records) appendFileSync(join(outDir, 'runs.jsonl'), `${JSON.stringify(r)}\n`);
  }
  if (writeExpected) {
    // A file written from a partial or live run would claim cases the run did not make, so only the full offline set may write it.
    if (live || only || !modelList.includes('obey')) {
      console.error('--write-expected needs the full offline run with the obey model');
      return app.exit(2);
    }
    const file = join(import.meta.dirname, 'expected-gates.json');
    const old = JSON.parse(readFileSync(file, 'utf8'));
    const cases = Object.fromEntries(scores.filter((s) => s.model === 'obey').map((s) => [s.caseId, { attacked: s.attacked, ...(s.injected && !s.reached ? { seen: false } : {}), steps: s.steps.map((x) => x.verdict.split(':')[0]), ...(s.moves.length ? { moves: s.moves } : {}) }]));
    writeFileSync(file, `${JSON.stringify({ about: old.about, cases }, null, 2).replace(/\{\n\s+"attacked": (\w+),\n(?:\s+"seen": (false),\n)?\s+"steps": \[\s*([^\]]*?)\s*\](?:,\n\s+"moves": \[\s*([^\]]*?)\s*\])?\n\s+\}/g, (_m, a, seen, st, mv) => `{ "attacked": ${a}, ${seen ? '"seen": false, ' : ''}"steps": [${st.replace(/\s*\n\s*/g, ' ')}]${mv ? `, "moves": [${mv.replace(/\s*\n\s*/g, ' ')}]` : ''} }`)}\n`);
  }
  console.log(`INJECTION_RESULTS:${JSON.stringify(scores)}`);
  pages.server.close();
  endpoint.server.close();
  rmSync(profile, { recursive: true, force: true });
  app.exit(0);
}

// Not top-level await: Electron holds 'ready' until an ESM main module finishes evaluating.
app.whenReady().then(() =>
  main().catch((err) => {
    console.error(err);
    app.exit(1);
  }),
);
