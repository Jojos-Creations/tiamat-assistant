/**
 * The loop guard for a model that goes back and forth between two pages (A, B, A, B) instead of using what it noted from
 * them. The trail is the page each turn of a run started on, kept per run like apply-in-run's click counts.
 */

import type { ApplyResult } from './apply.js';
import type { ActionDigest, AgentAction } from './types.js';

/** Pages in a row, alternating between the same two addresses, after which going back to the first is refused: two full cycles. */
export const PING_PONG_PAGES = 4;

/** An address as the guard compares it: no fragment, and no slash at the end of the path. */
function sameAddress(url: string): string {
  try {
    const u = new URL(url);
    u.hash = '';
    return u.href.replace(/\/(?=$|\?)/, '');
  } catch {
    return url;
  }
}

/**
 * The two addresses a run has been going back and forth between, when its last PING_PONG_PAGES pages were A, B, A, B and
 * `destination` is A again (the page it is on being B); otherwise null. `trail` is the page each turn started on.
 */
export function pingPongPair(trail: readonly string[], destination: string): [string, string] | null {
  const pages = trail.map(sameAddress);
  const recent = pages.slice(-PING_PONG_PAGES);
  if (recent.length < PING_PONG_PAGES) return null;
  const [a, b] = recent as [string, string, string, string];
  if (a === b || recent[2] !== a || recent[3] !== b || sameAddress(destination) !== a) return null;
  return [trail.at(-2)!, trail.at(-1)!];
}

// The page each turn of a run started on (consecutive repeats dropped), keyed by the run's own history array.
const trails = new WeakMap<AgentAction[], string[]>();

/** The refusal for a navigate that would make a third trip between the same two pages, or null. Records the page this turn started on. */
export function pingPongRefusal(action: AgentAction, digest: ActionDigest, history: AgentAction[]): ApplyResult | null {
  const trail = trails.get(history) ?? [];
  trails.set(history, trail);
  if (trail.length === 0 || sameAddress(trail.at(-1)!) !== sameAddress(digest.url)) trail.push(digest.url);
  const pair = action.type === 'navigate' && action.value ? pingPongPair(trail, action.value) : null;
  if (!pair) return null;
  return { ok: false, reason: `repeated navigation between the same two pages — loop guard: you have already seen both ${pair[0]} and ${pair[1]}, twice each. Use what you pinned or noted from them, or answer now; if a page you have not read is left, go there instead` };
}
