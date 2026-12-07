/**
 * The `look` action: the model asks to see one picture or chart the digest listed, and gets that element's
 * box as an image on its next turn.
 *
 * This is the on-demand sibling of the stuck-run screenshot (addons/assistant/main/electron/screenshot-redact.ts), for what the page
 * gives no words for: a chart without data, text drawn inside an image. It is off the default turn: nothing is
 * captured unless the model asks, and a run gets MAX_LOOKS_PER_RUN (addons/assistant/act/action-limits.ts) of them. The element is scrolled into view
 * and only its box is captured, through the SAME redaction pipeline as the stuck-run screenshot (emails, long
 * digit strings, long text, form inputs and other pictures are blacked out, and the bytes about to be sent are
 * checked); if that check cannot be passed, nothing is sent. The scan reads the top page, every open shadow root and every
 * same-origin frame in it, since the digest gives pictures there refs too; anything over the box it cannot read (a frame from
 * another site, a closed shadow root) refuses the look. A page script cannot see into a closed shadow root or a select's chosen
 * option, so the MAIN process also reads the page through the debugger (addons/assistant/main/electron/cdp-redact.ts), around the capture, and
 * redacts the union; if it cannot attach, or its read fails, or a frame from another site overlaps the box, nothing is sent. Only the exact element that was resolved is spared, matched by ref AND box.
 *
 * A human check is never a subject: a page showing one is refused outright (the loop's own wall detection hands it to
 * the person), and a ref inside a frame from another site is refused too, since that is where challenge widgets live
 * and the page cannot be read there. Works on a hidden window: the existing playback screenshots already capture those.
 */

import type { WebContents } from 'electron';
import { canLookAt, LOOKABLE_ROLES } from '../../act/action-limits.js';
import { frameIdOfRef } from '../../act/refs.js';
import type { ActionDigest } from '../../act/types.js';
import { CHALLENGE_MARKER_SCRIPT, interpretChallengeMarker } from '../../act/challenge-marker.js';
import { FIND_BY_REF_FN } from './find-by-ref.js';
import { evalMain } from './frame-eval.js';
import { openCdpSession } from './cdp-redact.js';
import { AFFINE_FN, type Rect } from './redact-geometry.js';
import { captureRedactedCrop, type CaptureResult, type PrivatePattern } from './screenshot-redact.js';

/** A look has to be quick: the page is already loaded and the script only scrolls and measures. */
const LOOK_SCRIPT_TIMEOUT_MS = 8_000;
/** The largest image sent, as base64 text. A bigger box is refused rather than shrunk, so what is sent is what was verified. */
const MAX_LOOK_BASE64 = 5_000_000;

export type LookResult = { ok: true; base64: string; name: string } | { ok: false; error: string };

const fail = (error: string): LookResult => ({ ok: false, error });

/**
 * Scrolls the element into view, waits for the page to settle, and reports its box in the top viewport, clipped to it
 * (`rect`, what is captured) and not clipped (`elementRect`, which the redaction uses to spare exactly this element).
 * The element may sit in an open shadow root or a same-origin frame; its box is mapped to top-page coordinates.
 */
function locateScript(ref: string, inner: boolean): string {
  return `(async () => {
    ${FIND_BY_REF_FN}
    ${AFFINE_FN}
    const ref = ${JSON.stringify(ref)};
    // For a link that is just a picture, the picture inside it, marked so the redaction spares that img and no other.
    const target = (found) => {
      if (!${inner}) return found.el;
      const pics = found.el.querySelectorAll('img');
      if (pics.length !== 1) return null;
      for (const old of found.el.ownerDocument.querySelectorAll('[data-sb-look]')) old.removeAttribute('data-sb-look');
      pics[0].setAttribute('data-sb-look', ref);
      return pics[0];
    };
    if (!sbFindByRef(document, ref, 0, 0)) return JSON.stringify({ error: 'the picture is no longer on the page' });
    sbFindByRef(document, ref, 0, 0).el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    // Not requestAnimationFrame: a hidden window may never run one.
    await new Promise((resolve) => setTimeout(resolve, 150));
    const found = sbFindByRef(document, ref, 0, 0);
    if (!found) return JSON.stringify({ error: 'the picture is no longer on the page' });
    const pic = target(found);
    if (!pic) return JSON.stringify({ error: 'the link no longer holds a single picture' });
    const box = sbMapRect(pic.getBoundingClientRect(), sbAffineOf(pic.ownerDocument.defaultView));
    const left = Math.max(0, box.x);
    const top = Math.max(0, box.y);
    const right = Math.min(window.innerWidth, box.x + box.width);
    const bottom = Math.min(window.innerHeight, box.y + box.height);
    if (right - left < 4 || bottom - top < 4) return JSON.stringify({ error: 'the picture has no visible area' });
    return JSON.stringify({ elementRect: box, rect: { x: Math.floor(left), y: Math.floor(top), width: Math.ceil(right - left), height: Math.ceil(bottom - top) } });
  })()`;
}

/** Captures the picture behind `ref` from this turn's digest, redacted (with a private page's `extra` patterns too); never throws. */
export async function captureLook(wc: WebContents, digest: ActionDigest, ref: string, extra: readonly PrivatePattern[] = []): Promise<LookResult> {
  try {
    if (wc.isDestroyed()) return fail('the page is gone');
    const el = digest.elements.find((e) => e.ref === ref);
    if (!el) return fail(`ref ${ref} is not in the current digest`);
    if (!canLookAt(el)) return fail(`look needs an image, a chart or a link marked picture; ref ${ref} is a ${el.role}`);
    if (el.frame || frameIdOfRef(ref) !== null) return fail('look cannot reach a picture inside an embedded frame from another site');

    // A human check is for the person, never for a look. The loop's wall detection already hands one off each turn;
    // this is the same fingerprint, checked again right before anything is captured.
    const marker = interpretChallengeMarker((await evalMain(wc, CHALLENGE_MARKER_SCRIPT, LOOK_SCRIPT_TIMEOUT_MS)) as string);
    if (marker) return fail('the page is showing a human check, which is left to the person; no picture of it is taken');

    const located = JSON.parse((await evalMain(wc, locateScript(ref, !LOOKABLE_ROLES.has(el.role)), LOOK_SCRIPT_TIMEOUT_MS)) as string) as { rect?: Rect; elementRect?: Rect; error?: string };
    if (!located.rect || !located.elementRect) return fail(located.error ?? 'could not find the picture on the page');

    // The main process reads the page itself through the debugger (closed shadow roots and a collapsed select are invisible to
    // a page script), around the capture only. No debugger, no look: this action has no consent dialog, so redaction is the guard.
    const session = openCdpSession(wc);
    if (!session) return fail('the picture could not be captured with personal text safely blacked out (the page could not be inspected, e.g. developer tools are open), so none was sent');
    let capture: CaptureResult | null;
    try {
      // No digest elements go in: the image carries no numbered ref labels, just the picture.
      capture = await captureRedactedCrop(wc, located.rect, { ...digest, elements: [] }, { ref, rect: located.elementRect }, (crop, spare) => session.scan(crop, spare, extra), extra);
    } finally {
      session.close();
    }
    if (!capture) return fail('the picture could not be captured with personal text safely blacked out (or something over it, such as a frame from another site or a closed component, could not be read), so none was sent');
    if (capture.base64.length > MAX_LOOK_BASE64) return fail('the picture is too large to send');
    return { ok: true, base64: capture.base64, name: el.name };
  } catch (err) {
    return fail(`could not take the picture: ${err instanceof Error ? err.message : String(err)}`);
  }
}
