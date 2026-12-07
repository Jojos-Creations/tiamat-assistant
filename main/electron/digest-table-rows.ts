/**
 * Page-side helper for the excerpt step: each tagged control's table row, built from the cells' visible text (`visible`
 * is the walk's own-text lookup), so a cell the page hid is not in it. One entry per row: the refs of the controls
 * tagged in it, and its text.
 */
export const TABLE_ROWS_FN = `function sbTableRows(visible) {
  const rows = [];
  const rowOf = new Map();
  for (const el of document.querySelectorAll('[data-sb-ref]')) {
    const tr = el.closest('tr');
    if (!tr || !tr.cells || tr.cells.length < 2 || rows.length >= 300) continue;
    let row = rowOf.get(tr);
    if (!row) {
      const text = Array.from(tr.cells).map((c) => visible(c).replace(/\\s+/g, ' ').trim()).filter(Boolean).join(' | ').slice(0, 160);
      row = [[], text];
      rowOf.set(tr, row);
      rows.push(row);
    }
    if (row[0].length < 20) row[0].push(el.getAttribute('data-sb-ref'));
  }
  return rows;
}`;
