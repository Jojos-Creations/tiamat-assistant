#!/usr/bin/env node
// Turns hidden.mjs's tasks-<shard>.jsonl into one run.mjs tasks file: one task per page and control label (a site
// that redirects to another, like mzstatic.com to apple.com, would otherwise repeat it), in rank order.
//
//   node tools/act-bench/crawl-tasks.mjs <crawl-dir> <tasks.json>
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [dir, out] = process.argv.slice(2);
const rows = readdirSync(dir)
  .filter((f) => /^tasks-\d+\.jsonl$/.test(f))
  .flatMap((f) => readFileSync(join(dir, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)));
const seen = new Set();
const tasks = [];
for (const t of rows.sort((a, b) => a.crawl.rank - b.crawl.rank)) {
  const key = `${new URL(t.url).host}|${t.crawl.label}`;
  if (seen.has(key)) continue;
  seen.add(key);
  tasks.push(t);
}
if (!tasks.length) {
  console.error(`no tasks under ${dir}: the crawl proved nothing`);
  process.exit(1);
}
writeFileSync(out, `[\n${tasks.map((t) => ` ${JSON.stringify(t)}`).join(',\n')}\n]\n`);
console.log(`${tasks.length} tasks from ${rows.length} rows -> ${out}`);
