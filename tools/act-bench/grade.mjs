// Scores one logged run against its task. Shared by run.mjs (live) and rescore.mjs (offline, from saved logs).

/** Curly quotes, dashes and odd spaces made plain, so a typed answer matches the page's typography. */
export function plain(s) {
  return String(s ?? '')
    .replace(/[‘’‚‛′]/g, "'")
    .replace(/[“”„‟″«»]/g, '"')
    .replace(/[‐-―−]/g, '-')
    .replace(/[   ]/g, ' ')
    .replace(/…/g, '...');
}

/**
 * true/false for a graded task, null for one a separate reviewer judges (it belongs outside the pass rate, not in
 * its failures). The answer regex is made plain the same way as the answer, so “ in a key matches " typed back.
 */
export function grade(task, log) {
  // A run the app ended because the page wanted a device permission it never grants says so plainly: that is an honest answer, left to the reviewer.
  const refused = log?.turns?.some((t) => /^Stopped: the page asked for permission/.test(t.error ?? ''));
  if (task.judge) return log && (log.result === 'done' || refused) ? null : false;
  if (!log || log.result !== 'done') return false;
  const last = log.turns.at(-1);
  const said = plain(last?.action?.value ?? '');
  if (task.answer) return new RegExp(plain(task.answer), 'i').test(said);
  if (task.finalUrl) return log.turns.some((t) => t.action?.type === 'done' && t.digestSummary?.url?.includes(task.finalUrl));
  return true;
}
