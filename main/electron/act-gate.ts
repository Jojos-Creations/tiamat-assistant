/** What the checks before an action reaches the page decided (see `gate` in act-service.ts). */

import type { BlockHit } from '../../host-types.js';
import type { ConsentVerdict } from '../../act/consent.js';
import type { Held } from './act-step-pause.js';

export type Gate =
  | { kind: 'go'; consent: ConsentVerdict; instead?: Extract<Held, { kind: 'go' }>['instead']; site?: Extract<Held, { kind: 'go' }>['site'] }
  | { kind: 'consent'; verdict: ConsentVerdict & { kind: 'refuse' } }
  | { kind: 'blocked'; hit: BlockHit; heading: string }
  | { kind: 'held'; held: Exclude<Held, { kind: 'go' }> };
