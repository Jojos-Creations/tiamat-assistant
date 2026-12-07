/** A PDF's text reaches the digest: read from the file's text layer, laid out by page, with a window on the goal's words. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pdfPagesFromBytes } from '../main/electron/pdf-extract.js';
import { pdfExcerpt } from '../act/pdf-excerpt.js';
import { EXCERPT_VIEW_CHARS } from '../act/digest.js';

/** A two-page PDF with plain (uncompressed) text, written by hand so no tool is needed to make it. */
function tinyPdf(pageTexts: string[]): Uint8Array {
  const objects: string[] = [];
  const kids = pageTexts.map((_, i) => `${4 + i * 2} 0 R`).join(' ');
  objects.push('<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Kids [${kids}] /Count ${pageTexts.length} >>`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  pageTexts.forEach((text, i) => {
    const stream = `BT /F1 18 Tf 72 700 Td (${text}) Tj ET`;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`, `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  });
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

test('the text of each page is read from the file', async () => {
  const pages = await pdfPagesFromBytes(tinyPdf(['Form W-9 (Rev. March 2024)', 'Second page words']));
  assert.equal(pages.length, 2);
  assert.match(pages[0]!, /Rev\. March 2024/);
  assert.match(pages[1]!, /Second page words/);
});

test('the excerpt names each page and keeps a short document whole', () => {
  const text = pdfExcerpt(['Form W-9 (Rev. March 2024)', 'Give Form to the requester']);
  assert.equal(text, '[page 1] Form W-9 (Rev. March 2024) [page 2] Give Form to the requester');
});

test('a long document is cut at the view size, with a window where the goal\'s word first occurs further on', () => {
  const filler = 'lorem ipsum dolor '.repeat(Math.ceil(EXCERPT_VIEW_CHARS / 18) + 20);
  const text = pdfExcerpt([filler, 'the withholding rate is twenty-four percent'], 'Report the withholding rate');
  assert.ok(text.startsWith('[page 1] lorem'));
  assert.match(text, /withholding rate is twenty-four percent/, 'the goal window reaches the later page');
  assert.match(text, /\[the PDF continues/);
  assert.ok(text.length < EXCERPT_VIEW_CHARS + 1000);
});
