/** The Assistant's public success rate from the allowance server, which Settings shows testers beside the outcome switch. */

export interface SuccessRate {
  rate: number;
  adventures: number;
  days: number;
}

/** `json` as a success rate worth showing, or null: the server sends a null rate until there are enough adventures. */
export function parseSuccessRate(json: unknown): SuccessRate | null {
  const r = (typeof json === 'object' && json !== null ? json : {}) as Record<string, unknown>;
  const { rate, adventures, days } = r;
  if (typeof rate !== 'number' || !(rate >= 0 && rate <= 1)) return null;
  if (!Number.isInteger(adventures) || !Number.isInteger(days) || (adventures as number) <= 0 || (days as number) <= 0) return null;
  return { rate, adventures: adventures as number, days: days as number };
}

/** Null without a server in this build, offline, or when the server has too few adventures to say. No Electron import, so tests run it in Node. */
export async function adventureSuccessRate(serverUrl: string | undefined, fetchImpl: typeof fetch = fetch): Promise<SuccessRate | null> {
  if (!serverUrl) return null;
  try {
    const res = await fetchImpl(`${serverUrl}/v1/stats/success`, { signal: AbortSignal.timeout(10_000) });
    return res.ok ? parseSuccessRate(await res.json()) : null;
  } catch {
    return null;
  }
}
