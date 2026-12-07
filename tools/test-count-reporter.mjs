// A node:test reporter that fails the run when a test was declared but its result never reached the parent, or a file
// stopped reporting before its own summary. The runner exits 0 in both cases, so without this a short count passes.
import path from 'node:path';

const rel = (file) => path.relative(process.cwd(), file);

export default async function* lostTestsReporter(source) {
  // --test-force-exit lets the parent exit while a file's last results are still in flight.
  if ([...process.execArgv, ...process.argv].includes('--test-force-exit')) {
    process.exitCode = 1;
    yield 'test-count: refusing --test-force-exit, which drops results from files still reporting and exits 0\n';
  }
  const open = new Map();
  const files = new Set();
  const summarized = new Set();
  let total;
  for await (const { type, data } of source) {
    if (type === 'test:summary') {
      if (data.file) summarized.add(data.file);
      else total = data.counts.tests;
      continue;
    }
    if ((type !== 'test:enqueue' && type !== 'test:complete') || !data.file) continue;
    // The runner names each file it starts after the file; a test declared in a helper module carries the helper's path.
    if (type === 'test:enqueue' && data.nesting === 0 && path.resolve(data.name) === data.file) files.add(data.file);
    const key = `${data.file}\0${data.nesting}\0${data.line}\0${data.column}\0${data.name}`;
    const n = (open.get(key)?.n ?? 0) + (type === 'test:enqueue' ? 1 : -1);
    if (n === 0) open.delete(key);
    else open.set(key, { n, label: `${rel(data.file)}${data.line ? `:${data.line}` : ''} ${data.name}` });
  }
  const unfinished = [...files].filter((f) => !summarized.has(f));
  const lost = [...open.values()].filter((v) => v.n > 0);
  if (total === undefined || unfinished.length || lost.length) {
    process.exitCode = 1;
    if (total === undefined) yield 'test-count: the run ended without its summary\n';
    for (const f of unfinished) yield `test-count: ${rel(f)} stopped before reporting its summary\n`;
    for (const t of lost) yield `test-count: declared but never reported: ${t.label}\n`;
    yield `test-count: FAIL, ${lost.length} test(s) lost and ${unfinished.length} file(s) cut short\n`;
    return;
  }
  yield `test-count: all ${total} tests in ${files.size} files reported\n`;
}
