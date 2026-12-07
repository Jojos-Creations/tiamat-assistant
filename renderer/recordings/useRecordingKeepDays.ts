import { useEffect, useState } from 'react';
import { tryBridge, type WithRecordings } from 'tiamat-renderer-host';

type Days = 0 | 1 | 7 | 30;

const listeners = new Set<(days: Days) => void>();

/** Settings calls this on a change so every line that names the time follows it without a reload. */
export function announceKeepDays(days: Days): void {
  for (const listener of listeners) listener(days);
}

/**
 * How many days recordings are kept, 0 when they are off or this computer cannot seal them, null until the answer
 * arrives. Shared by Settings and the lines under the goal fields so they cannot disagree.
 */
export function useRecordingKeepDays(): Days | null {
  const [days, setDays] = useState<Days | null>(null);
  useEffect(() => {
    listeners.add(setDays);
    const rec = tryBridge((b) => (b as typeof b & WithRecordings).recordings);
    if (!rec) setDays(0);
    else
      void Promise.all([rec.getKeepDays(), rec.keyStoreAvailable()]).then(
        ([d, sealed]) => announceKeepDays(sealed ? d : 0),
        () => announceKeepDays(0),
      );
    return () => void listeners.delete(setDays);
  }, []);
  return days;
}
