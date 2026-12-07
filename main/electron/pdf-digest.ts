/** Puts a PDF's text into the digest: the viewer shows a page of canvas, which reads as no text at all. */

import type { WebContents } from 'electron';
import type { ActionDigest } from '../../act/types.js';
import { pdfExcerpt } from '../../act/pdf-excerpt.js';
import { pdfPagesFromBytes } from './pdf-extract.js';

/** Chrome's built-in PDF viewer, the extension whose frame holds the page. */
const PDF_VIEWER_HOST = 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai';
const MAX_PDF_BYTES = 40 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 20_000;

const pagesOf = new WeakMap<WebContents, { url: string; pages: Promise<string[] | null> }>();

export function showsPdf(target: WebContents): boolean {
  return !target.isDestroyed() && target.mainFrame.framesInSubtree.some((f) => f.url.startsWith(PDF_VIEWER_HOST));
}

async function download(target: WebContents, url: string): Promise<string[] | null> {
  try {
    const res = await target.session.fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!res.ok) return null;
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length > MAX_PDF_BYTES) return null;
    return await pdfPagesFromBytes(bytes);
  } catch (err) {
    console.warn('[pdf] could not read the document text:', err);
    return null;
  }
}

/** `digest` with the PDF's text as its excerpt when the page is a PDF in the viewer; `digest` itself otherwise or when the file cannot be read. */
export async function withPdfText(target: WebContents, digest: ActionDigest, goal?: string): Promise<ActionDigest> {
  if (!showsPdf(target)) return digest;
  const url = target.getURL();
  if (!/^https?:/i.test(url)) return digest;
  const known = pagesOf.get(target);
  const entry = known && known.url === url ? known : { url, pages: download(target, url) };
  pagesOf.set(target, entry);
  const pages = await entry.pages;
  if (!pages || !pages.some((p) => p.trim())) return digest;
  return { ...digest, excerpt: pdfExcerpt(pages, goal) };
}
