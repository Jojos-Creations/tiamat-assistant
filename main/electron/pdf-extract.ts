/** Reads the text layer of a PDF file's bytes, one string per page. No electron import, so it runs under plain node too. */

/** A longer document is read for its first pages only: the digest has room for little more, and reading is bounded work. */
export const MAX_PDF_PAGES = 30;

export async function pdfPagesFromBytes(bytes: Uint8Array): Promise<string[]> {
  // Loaded on first use: most runs never meet a PDF, and the library is large.
  const { getDocumentProxy } = await import('unpdf');
  const pdf = await getDocumentProxy(bytes);
  const pages: string[] = [];
  for (let n = 1; n <= Math.min(pdf.numPages, MAX_PDF_PAGES); n += 1) {
    const page = await pdf.getPage(n);
    const content = await page.getTextContent();
    pages.push(content.items.map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : ' ') : '')).join(''));
  }
  return pages;
}
