/** The table rows the digest's text step names, re-checked here because the step's JSON may be the page's to shape. */

/** Table rows the parts name, and controls one row may name. */
const MAX_ROWS = 300;
const MAX_ROW_REFS = 20;

/** Each table row's visible text, by the refs of the controls in it, as far as the parts have the right shape. */
export function clampRows(raw: unknown): { refs: string[]; text: string }[] {
  const rows = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>).rows : null;
  const out: { refs: string[]; text: string }[] = [];
  for (const r of Array.isArray(rows) ? rows.slice(0, MAX_ROWS) : []) {
    if (!Array.isArray(r) || !Array.isArray(r[0]) || typeof r[1] !== 'string') continue;
    const refs = r[0].slice(0, MAX_ROW_REFS).filter((x): x is string => typeof x === 'string');
    const text = r[1].replace(/\s+/g, ' ').trim();
    if (refs.length && text) out.push({ refs, text });
  }
  return out;
}
