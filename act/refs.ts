/**
 * Which refs a frame is allowed to mint.
 *
 * The digest script numbers its refs from a counter that lives on the page's own `window`, so a page (or a frame
 * from another site) can seed that counter, or write `data-sb-ref` attributes itself, to hand out refs from
 * another frame's range. A click on such a ref would then land in the wrong frame. The main process knows which
 * frame each digest came from, so it checks every ref against that frame's range and drops the ones outside it.
 */

/** Refs minted inside a frame the page cannot read start at this multiple of the frame's id, so they never collide with the top page's. */
export const FRAME_REF_BASE = 100_000;

/** The number in an "e<n>" ref, or null for anything else. */
export function refNumber(ref: string): number | null {
  const m = /^e(\d+)$/.exec(ref);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isSafeInteger(n) ? n : null;
}

/**
 * Whether `ref` lies in the range its frame may use: below FRAME_REF_BASE for the top page (and the same-origin
 * frames it reads itself), or inside [id * BASE, (id + 1) * BASE) for the frame `frameTreeNodeId` names.
 */
export function refInRange(ref: string, frameTreeNodeId: number | null): boolean {
  const n = refNumber(ref);
  if (n === null) return false;
  if (frameTreeNodeId === null) return n < FRAME_REF_BASE;
  return n >= frameTreeNodeId * FRAME_REF_BASE && n < (frameTreeNodeId + 1) * FRAME_REF_BASE;
}

/** The frame a ref's number says it belongs to: null for the top page's range. */
export function frameIdOfRef(ref: string): number | null {
  const n = refNumber(ref);
  if (n === null || n < FRAME_REF_BASE) return null;
  return Math.floor(n / FRAME_REF_BASE);
}
