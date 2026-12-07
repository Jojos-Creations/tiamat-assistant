/**
 * Screenshot-assisted fallback for a stuck acting run.
 *
 * Promoted from the redact-screenshot.ts prototype ("Option B", now only in
 * git history), which answered the question this module now ships: can a DOM-driven
 * heuristic find personally-identifying text on a live page, black it out in
 * the actual captured pixels, and still let a vision-capable model find a
 * useful control from what's left? See
 * plans/records/act-screenshot-privacy-heuristics.md for the proof run (3
 * real pages, one with real synthetic PII).
 *
 * Design constraints carried over from the prototype, unchanged here:
 *   - Only ever captures a CROPPED rect of the page (DEFAULT_CROP_FRACTION),
 *     not the full viewport: less to redact, less to transmit, and every
 *     real "find the sign-in control" probe rect recorded during the proto
 *     run falls inside it (see computeCropRect's doc comment).
 *   - Redaction is verified against the EXACT base64 string about to be
 *     transmitted, not just the pre-serialization NativeImage — and if that
 *     verification finds even one non-black sample point in a PII region,
 *     this fails CLOSED (returns null, no image leaves the process) rather
 *     than shipping a screenshot it cannot prove is redacted. A privacy
 *     feature that silently ships an under-redacted image on its one bad day
 *     is worse than a feature that sometimes declines to help at all.
 *   - Every "pure" piece of this file's logic (crop-rect math, PII pattern
 *     matching, multi-point pixel verification, ref-label selection) is
 *     factored out from the Electron-only orchestration around it so it can
 *     be unit-tested directly under plain node — see addons/assistant/test/screenshot-redact.test.ts.
 *     The orchestration itself (buildScanScript/captureAnnotatedScreenshot)
 *     needs a real BrowserWindow and is proven by the prototype's live run,
 *     the same way actuate.ts's settle-wait is proven live rather than by a
 *     fake-window unit test.
 *   - 'electron' is loaded with a dynamic import inside the functions that
 *     actually need it (mirrors act-service.ts's own liveDeps() convention),
 *     never a static top-level import — so this module's pure functions stay
 *     importable, and testable, under plain node/tsx (addons/assistant/test/screenshot-redact.test.ts
 *     never touches the real Electron runtime, same as test/act-service.test.ts).
 *     Type-only references to BrowserWindow/WebContents are erased at compile
 *     time and cost nothing at runtime either way.
 */

import type { BrowserWindow, WebContents } from 'electron';
import type { ActionDigest } from '../../act/types.js';
import { evalMain } from './frame-eval.js';
import {
  DEFAULT_CROP_FRACTION,
  computeCropRect,
  selectRefLabels,
  toCropLocal,
  type LabelRef,
  type Rect,
  type SpareElement,
} from './redact-geometry.js';
import { BlackCaptureError, isAllBlack, verifyRedactionPoints } from './redact-pixels.js';
import { buildScanScript } from './redact-scan-script.js';
import type { PrivatePattern } from './redact-patterns.js';
export type { PrivatePattern };

/** The whole viewport, for a stuck run whose missing piece can be anywhere on screen (a star rating, a chart). */
export const FULL_VIEWPORT_FRACTION = { x: 0, y: 0, width: 1, height: 1 } as const;

export interface CaptureResult {
  /** Base64 PNG of the redacted, cropped, ref-labeled screenshot — the exact string that will be transmitted. */
  base64: string;
  labels: LabelRef[];
}

// ---------------------------------------------------------------------------
// Electron-only orchestration. Proven live (this entry's plan record) rather than by a fake-window unit test, the same
// way actuate.ts's settle-wait is — a real BrowserWindow's executeJavaScript,
// capturePage and a compositing <canvas> have no meaningful fake here.
// ---------------------------------------------------------------------------

function buildViewportScript(): string {
  return `JSON.stringify({ width: window.innerWidth, height: window.innerHeight })`;
}

interface ScanResponse {
  matches: { kind: 'email' | 'digits' | 'longtext' | 'group'; rects: Rect[] }[];
  liveRects: { ref: string; rect: Rect }[];
  boxes: Rect[];
  /** What overlaps the crop but could not be read; any entry means nothing is sent. */
  unscannable?: string[];
}

/** A second, independent read of the page supplied by the caller (addons/assistant/main/electron/cdp-redact.ts); null means it failed. */
export type ExtraScan = (crop: Rect, spare?: SpareElement) => Promise<{ rects: Rect[]; unscannable: string[] } | null>;

/** Every page-space rect to black out: what the scanner matched, plus the boxes of inputs and images. */
export function redactionRects(scan: Pick<ScanResponse, 'matches' | 'boxes'>): Rect[] {
  return [...scan.matches.flatMap((m) => m.rects), ...(Array.isArray(scan.boxes) ? scan.boxes : [])];
}

async function openCompositingWindow(): Promise<BrowserWindow> {
  const { BrowserWindow } = await import('electron');
  const win = new BrowserWindow({
    show: false,
    width: 100,
    height: 100,
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  await win.loadURL('data:text/html,<canvas id="c"></canvas>');
  return win;
}

let cachedCompositingWindow: BrowserWindow | null = null;

/** Reused across calls: a fresh BrowserWindow per call is a real resource risk, not just inefficient. */
async function getCompositingWindow(): Promise<BrowserWindow> {
  if (cachedCompositingWindow && !cachedCompositingWindow.isDestroyed()) return cachedCompositingWindow;
  cachedCompositingWindow = await openCompositingWindow();
  return cachedCompositingWindow;
}

/** Composite black PII boxes and numbered ref-label markers onto `originalDataUrl`, both already in the crop image's local coordinate space. */
async function compositeOverlay(
  canvasWin: BrowserWindow,
  originalDataUrl: string,
  piiRectsLocal: Rect[],
  labelsLocal: { label: number; rect: Rect }[],
): Promise<string> {
  const script = `(() => {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const c = document.getElementById('c');
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        const ctx = c.getContext('2d');
        ctx.drawImage(img, 0, 0);
        ctx.fillStyle = 'black';
        for (const r of ${JSON.stringify(piiRectsLocal)}) {
          ctx.fillRect(r.x, r.y, r.width, r.height);
        }
        for (const l of ${JSON.stringify(labelsLocal)}) {
          const cx = l.rect.x + Math.min(10, l.rect.width / 2);
          const cy = l.rect.y + Math.min(10, l.rect.height / 2);
          ctx.beginPath();
          ctx.arc(cx, cy, 9, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(255,0,0,0.9)';
          ctx.fill();
          ctx.fillStyle = 'white';
          ctx.font = 'bold 12px sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(String(l.label), cx, cy + 1);
        }
        resolve(c.toDataURL('image/png'));
      };
      img.src = ${JSON.stringify(originalDataUrl)};
    });
  })();`;
  return (await evalMain(canvasWin.webContents, script)) as string;
}

/**
 * The one screenshot-assisted fallback capture: crop, scan for PII, redact,
 * overlay numbered ref labels, verify the exact transmitted bytes, and fail
 * closed (null) on any capture/verification problem — never throws, so a
 * caller can treat this exactly like a missing/unavailable dependency.
 */
export async function captureAnnotatedScreenshot(
  wc: WebContents,
  digest: ActionDigest,
  fraction: Rect = DEFAULT_CROP_FRACTION,
  extra: readonly PrivatePattern[] = [],
): Promise<CaptureResult | null> {
  if (wc.isDestroyed()) return null;
  try {
    const viewport = JSON.parse((await evalMain(wc, buildViewportScript())) as string) as {
      width: number;
      height: number;
    };
    return await captureRedactedCrop(wc, computeCropRect(viewport, fraction), digest, undefined, undefined, extra);
  } catch (err) {
    console.warn(`[screenshot-redact] capture failed: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

/**
 * Captures `crop` (CSS px in the viewport), blacks out what the scanner and the always-redacted boxes cover,
 * labels the digest's refs inside it, verifies the exact bytes about to be sent, and returns null on any doubt.
 * `spare` names the one picture a look was asked for (its ref and exact box), whose own box is not blacked out. `extra` are a
 * private page's own patterns, blacked out too. Shared by the stuck
 * retry above and addons/assistant/main/electron/look.ts, so both go through one redaction path. Throws only if the page or capture
 * does; the callers turn that into their own failure.
 */
export async function captureRedactedCrop(
  wc: WebContents,
  crop: Rect,
  digest: ActionDigest,
  spare?: SpareElement,
  extraScan?: ExtraScan,
  extra: readonly PrivatePattern[] = [],
): Promise<CaptureResult | null> {
  if (wc.isDestroyed()) return null;
  const { nativeImage } = await import('electron');
  if (crop.width < 1 || crop.height < 1) return null;

  const scan = JSON.parse((await evalMain(wc, buildScanScript(crop, spare, extra))) as string) as ScanResponse;
  // Fail closed: anything overlapping the crop that the scan could not read might hold what it exists to hide.
  // A page that drops the field is treated as one that could not be read.
  if (!Array.isArray(scan.unscannable) || scan.unscannable.length > 0) {
    console.warn(`[screenshot-redact] failing closed: ${Array.isArray(scan.unscannable) ? scan.unscannable.join('; ') : 'the scan did not say what it could not read'}`);
    return null;
  }

  // The main process's own read (addons/assistant/main/electron/cdp-redact.ts), when the caller supplies one: a union with the page scan, and
  // anything it cannot read, or fails to read at all, means nothing is sent.
  let extraRects: Rect[] = [];
  if (extraScan) {
    const extra = await extraScan(crop, spare);
    if (!extra || extra.unscannable.length > 0) {
      console.warn(`[screenshot-redact] failing closed: ${extra ? extra.unscannable.join('; ') : 'the main-process read of the page failed'}`);
      return null;
    }
    extraRects = extra.rects;
  }

  let captured = await wc.capturePage(crop);
  if (captured.isEmpty()) return null;
  if (isAllBlack(captured)) {
    // One more try after asking the page to repaint: a layer that had not been drawn yet is drawn by now.
    wc.invalidate();
    await new Promise((resolve) => setTimeout(resolve, 400));
    captured = await wc.capturePage(crop);
    if (captured.isEmpty()) return null;
    if (isAllBlack(captured)) throw new BlackCaptureError();
  }
  const size = captured.getSize();
  const scaleX = crop.width > 0 ? size.width / crop.width : 1;
  const scaleY = crop.height > 0 ? size.height / crop.height : 1;

  // Page-space (CSS px) rects from the scan -> crop-local -> captured-image pixel space.
  const piiRectsLocal = [...redactionRects(scan), ...extraRects]
    .map((r) => toCropLocal(r, crop))
    .map((r) => ({ x: r.x * scaleX, y: r.y * scaleY, width: r.width * scaleX, height: r.height * scaleY }))
    .filter((r) => r.width > 0 && r.height > 0);

  const digestRefs = digest.elements.map((e) => e.ref);
  const labels = selectRefLabels(digestRefs, scan.liveRects, crop);
  const labelsLocal = labels.map((l) => {
    const local = toCropLocal(l.rect, crop);
    return { label: l.label, rect: { x: local.x * scaleX, y: local.y * scaleY, width: local.width * scaleX, height: local.height * scaleY } };
  });

  const canvasWin = await getCompositingWindow();
  const redactedDataUrl = await compositeOverlay(canvasWin, captured.toDataURL(), piiRectsLocal, labelsLocal);
  const redactedImage = nativeImage.createFromDataURL(redactedDataUrl);
  const base64 = redactedImage.toPNG().toString('base64');

  // Verify against the exact bytes about to be transmitted, not the pre-serialization image. Fail closed.
  const transmitted = nativeImage.createFromBuffer(Buffer.from(base64, 'base64'));
  const verify = verifyRedactionPoints(transmitted, piiRectsLocal);
  if (!verify.allBlack) {
    console.warn(
      `[screenshot-redact] failing closed: ${verify.pointsNonBlack}/${verify.pointsChecked} PII sample points were not black after redaction`,
    );
    return null;
  }

  return { base64, labels: labels.map(({ label, ref }) => ({ label, ref })) };
}

/**
 * Native consent prompt before a screenshot-assisted retry — flagged in the
 * plan record as a reversible assumption, not an owner ruling: no
 * consent-dialog precedent exists anywhere else in this repo, and
 * `dialog.showMessageBox` was the plainest option available. Only ever
 * reached right before a run would otherwise resolve 'stuck' (act-service.ts),
 * never on the happy path, so this should be rare in practice.
 *
 * `parent` is the app's own main window (addons/assistant/main/electron/act-service.ts's liveDeps
 * binds this to electron/main.ts's `mainWindow`), NEVER the acted-upon page
 * -- front-page-live-browsing-view (plans/queue.yaml): once the acting loop
 * can target the user's own shared, visible `<webview>` instead of a private
 * hidden window, `dialog.showMessageBox` still needs a real top-level
 * `BrowserWindow` to attach to (a `<webview>` guest's own `WebContents` was
 * never a valid dialog parent even before this change -- `win.webContents`
 * on the old hidden-window-only path happened to always resolve to one, but
 * that was incidental, not the actual requirement). `null` (no app window at
 * all, e.g. `electron . --act`'s CLI probe) shows the dialog unattached
 * rather than skipping the check.
 */
export async function checkScreenshotPermission(parent: BrowserWindow | null): Promise<boolean> {
  if (parent && parent.isDestroyed()) return false;
  const { dialog } = await import('electron');
  const options = {
    type: 'question' as const,
    buttons: ['Allow', 'Deny'],
    defaultId: 1,
    cancelId: 1,
    title: 'Screenshot-assisted retry?',
    message:
      "This action seems stuck. Allow a one-time screenshot of the top-right corner of the page (personal or sensitive text is automatically blacked out first) to help find the right control?",
  };
  const { response } = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
  return response === 0;
}
