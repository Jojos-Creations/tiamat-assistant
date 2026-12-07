import { hostLib } from '../../host-lib.js';
import type { BakedAllowance } from './allowance-settings.js';

/** The release settings the allowance server connection reads (`resolveAllowanceSettings`), from the Browser's one reader of the baked file. */
export function bakedAllowance(): BakedAllowance | null {
  return hostLib().release.baked() as BakedAllowance | null;
}
