/** Reading pixels of a captured image to prove a redaction held. Pure: no Electron. */

import type { Rect } from './redact-geometry.js';

// ---------------------------------------------------------------------------
// Pure logic: multi-point pixel verification (no Electron type dependency —
// SampleableImage is a narrow structural interface so this is testable with
// a plain fake object, not a real NativeImage).
// ---------------------------------------------------------------------------

export interface SampleableImage {
  getSize(): { width: number; height: number };
  toBitmap(): Buffer;
}

/**
 * Whether a capture holds no picture at all: every sampled pixel is black (or never painted). A window that is never
 * shown can hand back a black frame for a page with video or GPU layers; sending that tells the model nothing and looks
 * like a picture of the page, so it is refused instead. A grid of up to 32 x 32 points across the image is read.
 */
export function isAllBlack(img: SampleableImage): boolean {
  const { width, height } = img.getSize();
  if (width < 1 || height < 1) return false;
  const bitmap = img.toBitmap();
  const stepX = Math.max(1, Math.floor(width / 32));
  const stepY = Math.max(1, Math.floor(height / 32));
  for (let y = 0; y < height; y += stepY) {
    for (let x = 0; x < width; x += stepX) {
      const i = (y * width + x) * 4;
      if ((bitmap[i] ?? 0) > 2 || (bitmap[i + 1] ?? 0) > 2 || (bitmap[i + 2] ?? 0) > 2) return false;
    }
  }
  return true;
}

/** A capture that came back black even after a second try. */
export class BlackCaptureError extends Error {
  constructor() {
    super('the capture came back all black (this window is never shown, and its video or GPU layers were not painted into the picture), so no image was sent');
    this.name = 'BlackCaptureError';
  }
}

export function samplePixel(img: SampleableImage, x: number, y: number): [number, number, number, number] {
  const { width, height } = img.getSize();
  const bitmap = img.toBitmap(); // BGRA, per Electron docs
  const cx = Math.min(Math.max(0, Math.round(x)), Math.max(0, width - 1));
  const cy = Math.min(Math.max(0, Math.round(y)), Math.max(0, height - 1));
  const i = (cy * width + cx) * 4;
  const b = bitmap[i] ?? 0;
  const g = bitmap[i + 1] ?? 0;
  const r = bitmap[i + 2] ?? 0;
  const a = bitmap[i + 3] ?? 0;
  return [r, g, b, a];
}

/** 4 corners (inset so edge rounding/anti-aliasing can't hide a near-miss) + center. */
export function samplePointsForRect(r: Rect): { name: string; x: number; y: number }[] {
  const insetX = Math.min(2, r.width / 4);
  const insetY = Math.min(2, r.height / 4);
  return [
    { name: 'center', x: r.x + r.width / 2, y: r.y + r.height / 2 },
    { name: 'top-left', x: r.x + insetX, y: r.y + insetY },
    { name: 'top-right', x: r.x + r.width - insetX, y: r.y + insetY },
    { name: 'bottom-left', x: r.x + insetX, y: r.y + r.height - insetY },
    { name: 'bottom-right', x: r.x + r.width - insetX, y: r.y + r.height - insetY },
  ];
}

export interface VerifyPointsResult {
  pointsChecked: number;
  pointsNonBlack: number;
  allBlack: boolean;
}

/**
 * `transmitted` must be the image decoded FROM the exact base64 string about
 * to leave the process — see this file's header and
 * captureAnnotatedScreenshot below, which fails closed (returns null) if
 * `allBlack` comes back false for any PII rect.
 */
export function verifyRedactionPoints(transmitted: SampleableImage, piiRects: Rect[]): VerifyPointsResult {
  let pointsChecked = 0;
  let pointsNonBlack = 0;
  for (const rect of piiRects) {
    for (const point of samplePointsForRect(rect)) {
      pointsChecked += 1;
      const [r, g, b] = samplePixel(transmitted, point.x, point.y);
      if (!(r < 20 && g < 20 && b < 20)) pointsNonBlack += 1;
    }
  }
  return { pointsChecked, pointsNonBlack, allBlack: pointsNonBlack === 0 };
}
