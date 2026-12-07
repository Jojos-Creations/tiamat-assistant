import type { AllowanceStatus } from './assistantTypes.js';

/**
 * Whether the server sells to this account: always, unless every run is Haiku-only, when it sells only to a listed test
 * buyer, whose answer names what is on sale.
 */
export function buyingOpen(s: AllowanceStatus): boolean {
  return !s.haikuOnly || (s.sells?.length ?? 0) > 0;
}
