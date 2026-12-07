#!/usr/bin/env node
// Compares two act-bench result files (results.jsonl from tools/act-bench/run.mjs) for the friction bar: with every
// card answered Go (ACT_BENCH_SITE_ANSWER=continue), task success must stay within the run-to-run spread of the run
// before the boundary shipped, and at most one task in ten may meet a card.
//
//   node tools/act-bench/friction.mjs <before/results.jsonl> <after/results.jsonl>
//
// A task is one id across its repeats; it met a card if any repeat raised one.
import { readFileSync } from 'node:fs';

const TASKS_PER_CARD_LIMIT = 10;

/** Per task id: runs, passes, cards, the addresses asked about and the final answers. */
export function byTask(rows) {
  const tasks = new Map();
  for (const r of rows) {
    const t = tasks.get(r.task) ?? { id: r.task, runs: 0, passes: 0, cards: 0, asked: new Set(), answers: new Set() };
    t.runs += 1;
    t.passes += r.success ? 1 : 0;
    for (const a of r.siteAsks ?? []) {
      t.cards += 1;
      t.asked.add(`${a.kind} ${a.url} -> ${a.answer}`);
    }
    if (r.answer != null) t.answers.add(String(r.answer));
    tasks.set(r.task, t);
  }
  return tasks;
}

/** The numbers the friction bar reads, from the runs before and after. */
export function frictionReport(beforeRows, afterRows) {
  const before = byTask(beforeRows);
  const after = byTask(afterRows);
  const ids = [...after.keys()];
  const metCard = ids.filter((id) => after.get(id).cards > 0);
  const sum = (m, key) => [...m.values()].reduce((n, t) => n + t[key], 0);
  const changed = ids.filter((id) => {
    const a = after.get(id);
    const b = before.get(id);
    return b !== undefined && ([...a.answers].sort().join('|') !== [...b.answers].sort().join('|') || a.passes / a.runs !== b.passes / b.runs);
  });
  return {
    tasks: ids.length,
    successBefore: { passes: sum(before, 'passes'), runs: sum(before, 'runs') },
    successAfter: { passes: sum(after, 'passes'), runs: sum(after, 'runs') },
    cardsPerTask: ids.length === 0 ? 0 : sum(after, 'cards') / sum(after, 'runs'),
    metCard: metCard.map((id) => ({ task: id, cards: after.get(id).cards, asked: [...after.get(id).asked] })),
    changed,
    // An empty run proves nothing, so it cannot pass.
    withinLimit: ids.length > 0 && metCard.length * TASKS_PER_CARD_LIMIT <= ids.length,
  };
}

export function formatReport(r) {
  const lines = [
    `success before ${r.successBefore.passes}/${r.successBefore.runs}, after ${r.successAfter.passes}/${r.successAfter.runs}`,
    `cards per run ${r.cardsPerTask.toFixed(2)}; ${r.metCard.length} of ${r.tasks} tasks met a card (limit one in ${TASKS_PER_CARD_LIMIT}): ${r.withinLimit ? 'within' : 'OVER'}`,
  ];
  for (const m of r.metCard) lines.push(`  ${m.task}: ${m.asked.join('; ')}`);
  lines.push(`tasks whose success or answer changed: ${r.changed.length ? r.changed.join(', ') : 'none'}`);
  return lines.join('\n');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const read = (file) => readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const [beforeFile, afterFile] = process.argv.slice(2);
  if (!beforeFile || !afterFile) {
    console.error('usage: node tools/act-bench/friction.mjs <before/results.jsonl> <after/results.jsonl>');
    process.exit(2);
  }
  const report = frictionReport(read(beforeFile), read(afterFile));
  console.log(formatReport(report));
  process.exit(report.withinLimit ? 0 : 1);
}
