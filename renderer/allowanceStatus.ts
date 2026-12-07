/**
 * The allowance status for a panel that shows the balance: read on mount, and again when the account server says
 * the credits changed, so a purchase shows without a manual check.
 */
import { useEffect, useState } from 'react';
import type { AllowanceStatus } from './assistantTypes.js';
import { bridge } from './assistantBridge.js';

/** Whether an account change may have moved the balance: null means "read everything again". */
export function readsBalance(topics: readonly string[] | null): boolean {
  return topics === null || topics.some((t) => t === 'credits');
}

export function useAllowanceStatus(): [AllowanceStatus | null, (next: AllowanceStatus) => void] {
  const [status, setStatus] = useState<AllowanceStatus | null>(null);

  useEffect(() => {
    let cancelled = false;
    const read = () => {
      try {
        bridge()
          .allowance?.status()
          .then((s) => {
            if (!cancelled) setStatus(s);
          })
          .catch(() => {});
      } catch {} // No desktop bridge: no free adventures to offer.
    };
    read();
    let unlisten: (() => void) | undefined;
    try {
      unlisten = bridge().tiamatAccount?.onChanged?.((topics) => {
        if (readsBalance(topics)) read();
      });
    } catch {} // No desktop bridge: the balance is read once, as before.
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);
  return [status, setStatus];
}
