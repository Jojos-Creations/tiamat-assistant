/** What the model call's failure says. undici's own timeouts (no response headers in 300 s) surface as a bare "fetch failed"; they are timeouts, and say so. */

const UNDICI_TIMEOUTS = new Set(['UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_CONNECT_TIMEOUT']);

/** The code undici puts on the error or, for fetch, on its `cause`. */
const codeOf = (err: unknown): string | undefined => {
  const code = (e: unknown): unknown => (e && typeof e === 'object' ? (e as { code?: unknown }).code : undefined);
  const c = code(err) ?? code((err as { cause?: unknown } | null)?.cause);
  return typeof c === 'string' ? c : undefined;
};

export function fetchFailureMessage(err: unknown, aborted: boolean, timeoutMs: number): string {
  if (aborted) return `Claude call timed out after ${timeoutMs}ms`;
  const code = codeOf(err);
  if (code && UNDICI_TIMEOUTS.has(code)) return `Claude call timed out: the model did not answer in time (${code})`;
  return err instanceof Error ? err.message : String(err);
}
