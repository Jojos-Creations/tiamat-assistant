/**
 * The block-list guard of one acting run: a destination on a list ends the run before the page is touched.
 */
import type { WebContents } from 'electron';
import type { BlockHit } from '../../host-types.js';
import type { ActionDigest, AgentAction } from '../../act/types.js';
import type { RunDeps, RunProgress, RunResult } from './act-run-types.js';

/** Where an action would take the page, when it is a navigation or a click on a link. */
export function destinationOf(action: AgentAction, digest: ActionDigest): string | undefined {
  if (action.type === 'navigate') return action.value;
  if (action.type === 'click') return digest.elements.find((e) => e.ref === action.ref)?.href;
  return undefined;
}

export interface BlockGuardInit {
  deps: Pick<RunDeps, 'checkUrl' | 'emitWall' | 'lastCallStats' | 'captureScreenshot'>;
  allowAdult: boolean;
  runId: string;
  target: WebContents;
  onProgress: (p: RunProgress) => void;
}

/** The two checks of a run: `blockedBy` looks a destination up, `endBlocked` ends the run on a hit. */
export function createBlockGuard({ deps: d, allowAdult, runId, target, onProgress }: BlockGuardInit) {
  // One lookup per URL per run: the same page is seen again by the next turn's digest.
  const lookups = new Map<string, Promise<BlockHit | null>>();
  const blockedBy = async (candidate: string | undefined): Promise<BlockHit | null> => {
    if (!candidate || !d.checkUrl) return null;
    let pending = lookups.get(candidate);
    if (!pending) {
      pending = d.checkUrl(candidate, { allowAdult });
      lookups.set(candidate, pending);
    }
    return pending;
  };
  /** A hit ends the run: the wall names the list and the host, the receipt names the feed, and no further action is taken. */
  const endBlocked = async (
    hit: BlockHit,
    turn: number,
    destination: string,
    digestSummary: { url: string; title: string; elementCount: number },
    action?: AgentAction,
  ): Promise<RunResult> => {
    const reason = `${hit.list} list: ${hit.host}`;
    d.emitWall?.({ type: 'wall-detected', kind: 'blocked', reason, url: destination });
    const stats = d.lastCallStats?.() ?? null;
    // The run's own screenshot helper is not defined yet when a block is found before the first turn.
    let screenshot: string | undefined;
    try {
      screenshot = await d.captureScreenshot?.(target);
    } catch {
      screenshot = undefined;
    }
    onProgress({
      runId,
      turn,
      ...(action ? { action } : {}),
      digestSummary,
      error: `Blocked: ${reason} (${hit.source})`,
      stuckReason: 'blocked',
      stats,
      screenshot,
    });
    return 'stuck';
  };
  return { blockedBy, endBlocked };
}
