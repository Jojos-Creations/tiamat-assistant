// Preloaded into each test file's own process. Once the file's tests and hooks are done, anything still running (a
// timer, a server, a child process) would keep the file alive forever on Node 24, where --test-timeout bounds each
// test but nothing bounds the file. Exit after a grace period instead, and say why.
import { after } from 'node:test';
import path from 'node:path';

const GRACE_MS = Number(process.env.TEST_EXIT_GRACE_MS ?? 60_000);

// NODE_TEST_CONTEXT is set only in a file's own process, never in the runner that starts the files.
if (process.env.NODE_TEST_CONTEXT) {
  after(() => {
    setTimeout(() => {
      const file = path.relative(process.cwd(), process.argv[1] ?? '');
      process.stderr.write(`test-exit-guard: ${file} still had something running ${GRACE_MS} ms after its tests ended\n`);
      const handles = process._getActiveHandles().map((h) => (h?.constructor?.name === 'ChildProcess' ? `ChildProcess pid=${h.pid} exitCode=${h.exitCode} signalCode=${h.signalCode} killed=${h.killed} ${h.spawnargs?.slice(0, 2).join(' ')}` : h?.constructor?.name));
      process.stderr.write(`test-exit-guard: active resources ${JSON.stringify(process.getActiveResourcesInfo())}; handles ${JSON.stringify(handles)}\n`);
      process.exit(1);
    }, GRACE_MS).unref();
  });
}
