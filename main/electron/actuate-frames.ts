/** Reading the frames whose document the top page cannot reach, and finding the frame a ref belongs to. */

import type { WebContents, WebFrameMain } from 'electron';
import type { ActionDigest } from '../../act/types.js';
import { clampDigest } from '../../act/digest.js';
import { FRAME_REF_BASE, frameIdOfRef, refInRange } from '../../act/refs.js';
import { DIGEST_SCRIPT } from './digest-script.js';
import { evalIn } from './frame-eval.js';

/** Frames beyond this many are left out: an ad-heavy page has well over a hundred, and each costs a round trip. */
const MAX_EXTRA_FRAMES = 16;
export const FRAME_TIMEOUT_MS = 4_000;

/** The frame a ref belongs to when it was minted in a frame the top page cannot read; null for the top page and its same-origin frames. */
export function frameForRef(target: WebContents, ref: string): WebFrameMain | null {
  const id = frameIdOfRef(ref);
  if (id === null) return null;
  return target.mainFrame.framesInSubtree.find((f) => f.frameTreeNodeId === id && !f.detached) ?? null;
}

/**
 * Frames whose document the top page's own script cannot reach: a frame with another origin is a separate
 * document that `contentDocument` hides from the page. The main process can still run a script in it (it is
 * the browser's own frame tree, not the page reaching across), so each gets the same digest script, with
 * refs numbered in its own range. A frame with its parent's origin is covered by its parent's pass, except with
 * `sameOriginToo` (an empty top page): a frameset's <frame>s are not <iframe>s, so the page's script skips them. */
export function framesToRead(target: WebContents, sameOriginToo = false): WebFrameMain[] {
  const main = target.mainFrame;
  return main.framesInSubtree
    .filter((f) => f !== main && !f.detached && f.parent && f.url !== '' && f.url !== 'about:blank' && (sameOriginToo || !(f.origin !== 'null' && f.origin === f.parent.origin)))
    .slice(0, MAX_EXTRA_FRAMES);
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host || 'frame';
  } catch {
    return 'frame';
  }
}

export async function readFrame(frame: WebFrameMain): Promise<ActionDigest | null> {
  try {
    const script = `window.__sbActRefSeq = window.__sbActRefSeq || ${frame.frameTreeNodeId * FRAME_REF_BASE};\n${DIGEST_SCRIPT}`;
    const digest = clampDigest(await evalIn(frame, script, FRAME_TIMEOUT_MS), frame.url);
    // A frame can seed the counter or write data-sb-ref itself to claim refs in another frame's range; only its own are kept.
    return { ...digest, elements: digest.elements.filter((e) => refInRange(e.ref, frame.frameTreeNodeId)) };
  } catch {
    // A frame that is gone, still loading or busy is left out; the page's own digest still stands.
    return null;
  }
}

export const sameUrl = (a: string, b: string): boolean => a.split('#')[0] === b.split('#')[0];
