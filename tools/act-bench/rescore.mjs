#!/usr/bin/env node
// Re-grades a finished bench from its saved logs: no model calls, no browser.
//
//   node tools/act-bench/rescore.mjs --tasks <tasks.json> [--rekey <tasks-new.json>] <bench-dir> [<bench-dir> ...]
//
// <bench-dir> holds results.jsonl and logs/ as run.mjs writes them. With --rekey, each task id found there takes its
// answer/expected/goal from that file (a task listed with "dropped": true leaves the count). The old row's verdict is
// shown next to the new one, so every flip is listed. Exits 1 when no run could be re-graded.
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { grade } from './grade.mjs';

const args = process.argv.slice(2);
const opt = (n) => (args.includes(`--${n}`) ? args.splice(args.indexOf(`--${n}`), 2)[1] : null);
const tasksFile = opt('tasks');
const rekeyFile = opt('rekey');
const dirs = args;
if (!tasksFile || !dirs.length) {
  console.error('usage: rescore.mjs --tasks <tasks.json> [--rekey <file>] <bench-dir>...');
  process.exit(2);
}
const tasks = Object.fromEntries(JSON.parse(readFileSync(tasksFile, 'utf8')).map((t) => [t.id, t]));
const rekey = rekeyFile ? Object.fromEntries(JSON.parse(readFileSync(rekeyFile, 'utf8')).map((t) => [t.id, t])) : {};

let regraded = 0;
const out = {};
for (const dir of dirs) {
  const rows = readFileSync(join(dir, 'results.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const side = { runs: rows.length, oldPass: 0, oldFail: 0, oldNull: 0, pass: 0, fail: 0, awaitingJudge: 0, dropped: 0, toPass: [], toFail: [] };
  for (const r of rows) {
    const base = tasks[r.task];
    if (!base) throw new Error(`${r.task} is not in ${tasksFile}`);
    const k = rekey[r.task];
    if (r.success === true) side.oldPass++; else if (r.success === null) side.oldNull++; else side.oldFail++;
    if (k?.dropped) { side.dropped++; continue; }
    const task = k ? { ...base, ...k } : base;
    const p = join(dir, 'logs', `${r.model}__${r.task}__${r.rep}.json`);
    const log = existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null;
    const g = grade(task, log);
    regraded++;
    if (g === null) { side.awaitingJudge++; continue; }
    if (g) side.pass++; else side.fail++;
    if (g && r.success !== true) side.toPass.push(`${r.task}#${r.rep}`);
    if (!g && r.success === true) side.toFail.push(`${r.task}#${r.rep}`);
  }
  side.oldRate = +(100 * side.oldPass / side.runs).toFixed(1);
  side.rate = +(100 * side.pass / (side.pass + side.fail)).toFixed(1);
  out[dir] = side;
}
console.log(JSON.stringify(out, null, 1));
if (!regraded) {
  console.error('no run was re-graded: this proved nothing');
  process.exit(1);
}
