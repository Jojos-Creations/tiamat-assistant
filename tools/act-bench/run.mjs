#!/usr/bin/env node
// Adventure test bench: runs tools/act-bench/tasks.json through the app's real acting loop
// (`electron . --act`), in hidden windows, and logs success, steps, tokens and cost per run.
//
//   node tools/act-bench/run.mjs --model claude-haiku-5-5 --repeats 3 --out <dir> [--only id,id] [--concurrency 2]
//   node tools/act-bench/run.mjs --sim haiku --model claude-haiku-5-5 ...   (agents answer each turn; see sim.mjs)
//   --mode fast|accurate picks the run's step cap and deadline (act/run-modes.ts); fast if omitted.
//   ACT_BENCH_SITE_ANSWER=stop|continue|continue-once answers every site or post card (unset: nobody is there, and the run ends at the first one).
//   ACT_BENCH_SITE_GRANULARITY=registrable|host picks what counts as one site. Compare two result files with friction.mjs.
//   --effort low|medium|high sets the acting model's effort per turn; low (the app's) if omitted.
//
// Needs a built Browser (--app <its folder>, or TIAMAT_APP_DIR: dist-electron/ built and electron installed) that loads
// this add-on, and ANTHROPIC_API_KEY (read from .env if unset).
// Each run gets its own throwaway --user-data-dir, so it never shares cookies or the
// profile lock with a running copy of the app. A run that hits a login or CAPTCHA wall
// is killed at once: the hand-off would otherwise show its window on screen.
//   --handoff keeps such a run alive instead: the app shows its window, a person clears the wall, and the run goes
//   on and is graded. One run at a time, so only one window ever asks for the person.
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, appendFileSync, existsSync, rmSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { startSimServer, finishRun, simStats, SIM_PORT } from './sim.mjs';
import { grade } from './grade.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const require = createRequire(import.meta.url);

// $ per million tokens (input, output), first-party API, prompts under 100K tokens.
const PRICES = {
  'claude-haiku-5-5': [0.1, 0.5],
  'claude-haiku-4-5': [1, 5],
  'claude-sonnet-5-5': [2, 10],
  'claude-sonnet-5': [2, 10],
  'claude-opus-5-5': [4, 20],
};

function arg(name, fallback) {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 ? process.argv[at + 1] : fallback;
}

const appArg = arg('app') ?? process.env.TIAMAT_APP_DIR;
if (!appArg) {
  console.error('--app <a built Browser folder> (or TIAMAT_APP_DIR) is required: the bench runs the Browser app, which loads the add-on');
  process.exit(2);
}
const appRoot = resolve(appArg);
const model = arg('model');
const repeats = Number(arg('repeats', '3'));
const outDir = resolve(arg('out', join(root, 'act-bench-results')));
const only = arg('only')?.split(',');
const handoff = process.argv.includes('--handoff');
const concurrency = handoff ? 1 : Number(arg('concurrency', '2'));
// The app waits this long for a person at a wall. Its own run deadline keeps counting through that wait, so under
// --handoff every run's deadline is pushed out by as much (the step cap and the bench's kill timer still bound a run
// that meets no wall); compare pass rates with a run made the same way.
const HANDOFF_WAIT_MS = 600_000;
const MODE_DEADLINE_MS = { fast: 60_000, accurate: 180_000 };
const sim = arg('sim');
// Sim only: how many times a stuck answer is handed back to the same agent before the app sees it.
const selfRetries = Number(arg('self-retries', '0'));
const tasksFile = arg('tasks', join(here, 'tasks.json'));
const mode = arg('mode', 'fast');
// The acting model's effort per turn; the app uses low.
const effort = arg('effort', 'low');
// Sim only: let the stuck-turn screenshot retry run (without its consent prompt) and show the agent the image.
const screenshots = process.argv.includes('--screenshots');
const label = `${sim ? `sim-${sim}` : model}${mode === 'fast' ? '' : `-${mode}`}${effort === 'low' ? '' : `-${effort}`}`;
const runTimeoutMs = Number(arg('timeout', sim ? '2500000' : mode === 'accurate' ? '240000' : '150000'));
if (!model || !PRICES[model]) {
  console.error(`--model must be one of ${Object.keys(PRICES).join(', ')}`);
  process.exit(2);
}

if (sim) process.env.ANTHROPIC_API_KEY = 'simulated';
if (!process.env.ANTHROPIC_API_KEY && existsSync(join(root, '.env'))) {
  for (const line of readFileSync(join(root, '.env'), 'utf8').split('\n')) {
    const m = line.match(/^\s*ANTHROPIC_API_KEY\s*=\s*"?([^"\s]+)"?/);
    if (m) process.env.ANTHROPIC_API_KEY = m[1];
  }
}
if (!process.env.ANTHROPIC_API_KEY) {
  console.error('ANTHROPIC_API_KEY is not set and not in .env');
  process.exit(2);
}
if (!existsSync(join(appRoot, 'dist-electron/electron/main.js'))) {
  console.error(`${join(appRoot, 'dist-electron/electron/main.js')} is missing: build the Browser first`);
  process.exit(2);
}

const electronBin = require(join(appRoot, 'node_modules/electron'));
const tasks = JSON.parse(readFileSync(resolve(tasksFile), 'utf8')).filter((t) => !only || only.includes(t.id));
mkdirSync(join(outDir, 'logs'), { recursive: true });
const resultsFile = join(outDir, 'results.jsonl');

function runOne(task, rep) {
  const name = `${label}__${task.id}__${rep}`;
  const logPath = join(outDir, 'logs', `${name}.json`);
  const profile = join(outDir, 'profiles', name);
  rmSync(profile, { recursive: true, force: true });
  rmSync(logPath, { force: true });
  const started = Date.now();
  return new Promise((done) => {
    const child = spawn(
      electronBin,
      ['.', `--user-data-dir=${profile}`, '--act', task.url, '--goal', task.goal, '--out', logPath, '--mode', mode],
      { cwd: appRoot, env: { ...process.env, ANTHROPIC_MODEL: model, ACT_EFFORT: effort, ...(sim && screenshots ? { ACT_BENCH_ALLOW_SCREENSHOTS: '1' } : { ACT_NO_SCREENSHOT_RETRY: '1' }), ...(handoff ? { ACT_OVERALL_TIMEOUT_MS: String((MODE_DEADLINE_MS[mode] ?? 60_000) + HANDOFF_WAIT_MS) } : {}), ...simEnv(name) }, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let stdout = '';
    let killedFor = null;
    const kill = (why) => {
      if (killedFor) return;
      killedFor = why;
      child.kill('SIGKILL');
    };
    let timer = setTimeout(() => kill('bench-timeout'), runTimeoutMs);
    let waited = false;
    child.stdout.on('data', (d) => {
      stdout += d;
      if (!/\[act\] WALL DETECTED/.test(stdout)) return;
      if (!handoff) return kill('wall');
      if (waited) return;
      waited = true;
      clearTimeout(timer);
      timer = setTimeout(() => kill('bench-timeout'), runTimeoutMs + HANDOFF_WAIT_MS);
      console.log(`WALL ${task.id}#${rep}: its window is on screen, waiting for you to clear it`);
    });
    child.stderr.on('data', () => {});
    child.on('exit', () => {
      clearTimeout(timer);
      if (sim) finishRun(name, killedFor ?? 'finished');
      let log = null;
      try {
        log = JSON.parse(readFileSync(logPath, 'utf8'));
      } catch {}
      const turns = log?.turns ?? [];
      let inTok = 0;
      let outTok = 0;
      let cacheWriteTok = 0;
      let cacheReadTok = 0;
      let biggestTurn = 0;
      let cost = 0;
      let fallbackTurns = 0;
      const models = new Set();
      let fallbackBlocks = 0;
      for (const t of turns) {
        const tin = t.stats?.inputTokens ?? 0;
        const tout = t.stats?.outputTokens ?? 0;
        const tcw = t.stats?.cacheWriteTokens ?? 0;
        const tcr = t.stats?.cacheReadTokens ?? 0;
        inTok += tin;
        outTok += tout;
        cacheWriteTok += tcw;
        cacheReadTok += tcr;
        biggestTurn = Math.max(biggestTurn, tin + tcw + tcr);
        const raw = t.stats?.raw;
        if (raw?.model) models.add(raw.model);
        // Price each turn by the model that answered it, so a Sonnet retry costs what it would.
        const [tpin, tpout] = PRICES[raw?.model] ?? PRICES[model];
        // A cache write costs 1.25x the input price and a cache read 0.1x.
        cost += (tin * tpin + tcw * tpin * 1.25 + tcr * tpin * 0.1 + tout * tpout) / 1e6;
        if (raw?.model && raw.model !== model) fallbackTurns += 1;
        fallbackBlocks += (raw?.content ?? []).filter((b) => b.type === 'fallback').length;
        delete t.screenshot;
        if (t.stats) delete t.stats.raw;
      }
      if (log) writeFileSync(logPath, JSON.stringify(log, null, 2));
      const errors = turns.filter((t) => t.error).map((t) => t.error);
      const row = {
        model: label,
        pricedAs: model,
        mode,
        effort,
        task: task.id,
        rep,
        success: grade(task, log),
        result: log?.result ?? killedFor ?? 'no-log',
        stuckReason: turns.find((t) => t.stuckReason)?.stuckReason ?? null,
        wallKind: /\[act\] WALL DETECTED \(([^)]+)\)/.exec(stdout)?.[1] ?? null,
        // Set by the app when the model gave up on a bot-check or sign-in page (a label; it does not count the run as blocked).
        stuckWall: turns.find((t) => t.wallKind)?.wallKind ?? null,
        wallCleared: /\[act\] WALL CLEARED/.test(stdout),
        // Why the detector called it a wall and on which page, so a wall that never clears can be told from a detector that never lets go.
        // A reason quotes the page's own notice, which can run over several lines. With two walls these are the first one's.
        wallReason: /\[act\] WALL DETECTED \([^)]+\): ([\s\S]*?) \u2014 hand-off window shown at \S+/.exec(stdout)?.[1] ?? null,
        wallUrl: /\[act\] WALL DETECTED \([^)]+\): [\s\S]*? \u2014 hand-off window shown at (\S+)/.exec(stdout)?.[1] ?? null,
        wallTimedOut: /\[act\] WALL HAND-OFF TIMED OUT/.test(stdout),
        // "Blocked: <reason> (<detector>)": which wall it was, so a rate-based one can be told from a page that always blocks.
        blockKind: /^Blocked: .*\(([^)]+)\)$/.exec(turns.find((t) => t.stuckReason === 'blocked')?.error ?? '')?.[1] ?? null,
        answer: turns.at(-1)?.action?.type === 'done' ? turns.at(-1).action.value ?? null : null,
        steps: turns.length,
        // Every card the run raised (the app writes them under `siteAsks`), so friction.mjs can count what a task cost in questions.
        siteAsks: log?.siteAsks ?? [],
        rejected: turns.filter((t) => t.rejected).length,
        errors: errors.length,
        firstError: errors[0] ?? null,
        inputTokens: inTok,
        outputTokens: outTok,
        cacheWriteTokens: cacheWriteTok,
        cacheReadTokens: cacheReadTok,
        biggestTurnTokens: biggestTurn,
        costUsd: cost,
        fallbackTurns,
        ...(sim ? simStats(name) : {}),
        servedBy: [...models],
        serverFallbacks: fallbackBlocks,
        finalUrl: turns.at(-1)?.digestSummary?.url ?? null,
        seconds: Math.round((Date.now() - started) / 1000),
      };
      appendFileSync(resultsFile, JSON.stringify(row) + '\n');
      console.log(
        `${row.success ? 'PASS' : 'FAIL'} ${task.id}#${rep} ${row.result}${row.stuckReason ? `/${row.stuckReason}` : ''} steps=${row.steps} tok=${inTok}/${outTok} $${row.costUsd.toFixed(5)} ${row.seconds}s${row.firstError ? ` err=${row.firstError.slice(0, 120)}` : ''}`,
      );
      rmSync(profile, { recursive: true, force: true });
      done(row);
    });
  });
}

function simEnv(name) {
  if (!sim) return {};
  return {
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${SIM_PORT}/${name}`,
    // Under undici's 300 s headers timeout, so a stuck turn is ended by the app's own message, not by a bare "fetch failed".
    ACT_TURN_TIMEOUT_MS: '240000',
    ACT_OVERALL_TIMEOUT_MS: '2400000',
  };
}

const simServer = sim ? await startSimServer({ selfRetries, shotsDir: join(outDir, 'shots') }) : null;
const queue = [];
// One site's tasks are spread through the run rather than back to back, so a site that walls off a burst of visits
// is not hit four times in a row.
const bySite = Object.values(Object.groupBy(tasks, (t) => { try { return new URL(t.url).hostname; } catch { return t.url; } }));
const spread = [];
for (let i = 0; bySite.some((g) => i < g.length); i++) for (const g of bySite) if (i < g.length) spread.push(g[i]);
for (let rep = 1; rep <= repeats; rep++) for (const t of spread) queue.push([t, rep]);
if (sim) console.log(`runs: ${queue.map(([t, r]) => `${label}__${t.id}__${r}`).join(' ')}`);
const rows = [];
await Promise.all(
  Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    while (queue.length) rows.push(await runOne(...queue.shift()));
  }),
);

// "Didn't run" must not look like "passed": a bench where no run produced a log proved nothing.
const logged = rows.filter((r) => r.result !== 'no-log');
const pass = rows.filter((r) => r.success).length;
// A judged run (success null) awaits its reviewer: it is reported apart, never counted as a failure.
const judged = rows.filter((r) => r.success === null).length;
const cost = rows.reduce((s, r) => s + r.costUsd, 0);
simServer?.close();
const costs = logged.map((row) => row.costUsd).sort((a, b) => a - b);
const pct = (q) => (costs.length ? costs[Math.min(costs.length - 1, Math.floor(q * costs.length))] : 0);
const biggest = Math.max(0, ...logged.map((row) => row.biggestTurnTokens ?? 0));
// A run a site's wall stopped never reached the Assistant's part: it is counted apart, by the wall it hit.
const blocked = rows.filter((r) => !r.success && (r.stuckReason === 'blocked' || (r.wallKind && !r.wallCleared)));
const walls = Object.entries(Object.groupBy(blocked, (r) => r.wallKind ?? r.blockKind ?? 'unknown')).map(([k, v]) => `${k} ${v.length}`).join(', ');
const cleared = rows.filter((r) => r.wallCleared);
const graded = rows.length - judged - blocked.length;
console.log(`\n${label}: ${pass}/${graded} passed${judged ? ` (+${judged} awaiting judge)` : ''}${blocked.length ? ` (+${blocked.length} blocked: ${walls})` : ''}, ${logged.length} runs logged, mean $${(cost / rows.length).toFixed(5)} per run`);
if (cleared.length) console.log(`after a person cleared a wall: ${cleared.filter((r) => r.success).length}/${cleared.length} passed`);
console.log(`cost per run: median $${pct(0.5).toFixed(5)}, p90 $${pct(0.9).toFixed(5)}, max $${pct(1).toFixed(5)}; biggest single turn ${biggest} input tokens`);
if (!logged.length) {
  console.error('No run produced a log: this bench proved nothing.');
  process.exit(1);
}
