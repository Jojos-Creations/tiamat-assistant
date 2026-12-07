/**
 * The deployed module: the server itself (worker.ts) plus the entrypoint other Workers call. It is apart from
 * worker.ts because `cloudflare:workers` exists only in the Workers runtime, and the tests load worker.ts in Node.
 */

import { WorkerEntrypoint } from 'cloudflare:workers';
import type { Env } from './env.js';
import { type AlphaSummary, alphaSummary } from './feed.js';
import { liveEnv } from './worker.js';

// Named one by one: the runtime reads every export of the deployed module as something it may be asked to run, so a
// helper function exported from worker.ts stays out.
export {
  AccountLedger,
  AdminStore,
  AlphaInvites,
  BackupIndex,
  DeviceRegistry,
  GlobalBudget,
  LinkStore,
  OutcomeStats,
  PendingStore,
  ProfileStore,
  ReportStore,
} from './worker.js';
export { default } from './worker.js';

/**
 * Read by the status watcher through a service binding. A named entrypoint has no public address, so only a Worker
 * in this Cloudflare account that binds to it can call it, and it needs no token.
 */
export class StatusFeed extends WorkerEntrypoint<Env> {
  async summary(): Promise<AlphaSummary> {
    return alphaSummary(await liveEnv(this.env), Date.now());
  }
}
