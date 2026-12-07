/**
 * Judging a move the page makes by itself (a script, a meta refresh, a server redirect, a form posting into a frame)
 * in the driver, before its request goes. The driver's navigation events are synchronous and cannot wait for the
 * person, so a move the site rules do not allow is stopped here and recorded; the loop raises the card before the next
 * turn (addons/assistant/main/electron/act-site-gate.ts).
 */
import { judgeMove, judgeRedirect, normalizeUrl, type RunSites } from '../../act/site-boundary.js';

/** A navigation the run allowed or the person said yes to: its own redirects that stay on its site are accepted. */
export type Expected = { from: string | null; to: string; via?: 'result-link' };

/** Where the run is, and what the hooks have stopped. One per run, shared by the gate and the hooks. */
export interface Where {
  /** The last page the rules accepted; null until the first landing. */
  at: string | null;
  expected: Expected | null;
  /** The first move the hooks stopped that the person may allow; the loop asks about it. */
  stopped: { url: string; from: string | null } | null;
  /** Why the hooks stopped a move that is refused outright, not asked. */
  refused: 'typed' | 'local' | 'not-web' | 'search-exit' | null;
  /** A page the person's own panel moved to by itself, which the driver has not followed. */
  panel: string | null;
}

export const startWhere = (start: string): Where => ({ at: null, expected: { from: null, to: start }, stopped: null, refused: null, panel: null });

/** One move the driver reports. `from` is the address of the main frame when it started. */
export interface PageMove {
  kind: 'navigate' | 'redirect' | 'frame';
  url: string;
  from: string;
  /** For `frame`: the frame already holds a document, and the page's own main frame started the move. */
  steered?: boolean;
}

/** True when the move may go. Otherwise it is recorded in `where` and must be prevented. */
export function judgePageMove(where: Where, sites: RunSites, move: PageMove): boolean {
  const { url, from } = move;
  const same = (expected: Expected | null): boolean => expected !== null && normalizeUrl(url) === normalizeUrl(expected.to);
  // An embedded frame loading its own content is the page's business; one the main frame steers to another site is not.
  if (move.kind === 'frame' && move.steered !== true) return true;
  if (move.kind === 'navigate' && same(where.expected)) return true;
  const verdict =
    move.kind === 'redirect'
      ? judgeRedirect(sites, { navigation: where.expected ?? { from, to: from }, hop: url })
      : judgeMove(sites, { from, to: url });
  if (verdict.kind === 'go') {
    if (move.kind === 'navigate') where.expected = { from, to: url };
    return true;
  }
  if (verdict.kind === 'refuse') where.refused ??= verdict.reason;
  else where.stopped ??= { url, from: where.at ?? from };
  return false;
}
