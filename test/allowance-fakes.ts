/** In-memory Durable Objects and an environment for server/allowance tests. */

import { AccountLedger, AdminStore, AlphaInvites, DeviceRegistry, GlobalBudget, OutcomeStats, PendingStore, ReportStore } from '../server/allowance/src/worker.js';
import type { DurableObjectNamespace, DurableObjectState, Env } from '../server/allowance/src/env.js';

export const KEY = 'sk-ant-TESTKEY-0123456789';
export const SECRET = 'session-secret-for-tests';
export const STATS_HASH_SECRET = 'stats-hash-secret-for-tests';

/** Yields on every read and write, the way a Durable Object interleaves requests at each await. */
export class FakeStorage {
  readonly map = new Map<string, unknown>();
  async get<T>(k: string): Promise<T | undefined> {
    await new Promise((r) => setImmediate(r));
    const v = this.map.get(k);
    return v === undefined ? undefined : (structuredClone(v) as T);
  }
  async put<T>(k: string, v: T): Promise<void> {
    await new Promise((r) => setImmediate(r));
    this.map.set(k, structuredClone(v));
  }
  async delete(k: string): Promise<boolean> {
    await new Promise((r) => setImmediate(r));
    return this.map.delete(k);
  }
  async list<T>(options: { prefix: string }): Promise<Map<string, T>> {
    await new Promise((r) => setImmediate(r));
    return new Map([...this.map].filter(([k]) => k.startsWith(options.prefix)).map(([k, v]) => [k, structuredClone(v) as T]));
  }
}

export function namespace(make: (s: DurableObjectState) => { fetch(r: Request): Promise<Response> }) {
  const objects = new Map<string, { fetch(r: Request): Promise<Response>; storage: FakeStorage }>();
  const ns: DurableObjectNamespace & { storage(name: string): FakeStorage } = {
    idFromName: (name) => ({ toString: () => name }),
    get: (id) => {
      const name = id.toString();
      let o = objects.get(name);
      if (!o) {
        const storage = new FakeStorage();
        o = Object.assign(make({ storage }), { storage });
        objects.set(name, o);
      }
      return o;
    },
    storage: (name) => (ns.get(ns.idFromName(name)) as unknown as { storage: FakeStorage }).storage,
  };
  return ns;
}

export function makeEnv(over: Partial<Env> = {}) {
  const env = {
    ANTHROPIC_API_KEY: KEY,
    SESSION_SECRET: SECRET,
    FUNDED_TURNS: 'on',
    DAILY_CAP_USD: '100',
    ACCOUNT_DAILY_CAP_USD: '100',
    WELCOME_ADVENTURES: '25',
    ANTHROPIC_BASE_URL: 'https://anthropic.test',
    // The objects read the binding when they are made, so a test's ACCOUNT_EVENTS (in `over`) reaches them.
    ACCOUNTS: namespace((s) => new AccountLedger(s, env)),
    BUDGET: namespace((s) => new GlobalBudget(s)),
    DEVICES: namespace((s) => new DeviceRegistry(s)),
    PENDING: namespace((s) => new PendingStore(s)),
    STATS: namespace((s) => new OutcomeStats(s)),
    REPORTS: namespace((s) => new ReportStore(s)),
    INVITES: namespace((s) => new AlphaInvites(s)),
    ADMIN: namespace((s) => new AdminStore(s)),
    GOOGLE_CLIENT_ID: 'client-123.apps.googleusercontent.com',
    GOOGLE_CLIENT_SECRET: 'google-secret',
    GOOGLE_TOKEN_URL: 'https://google.test/token',
    APPLE_SERVICES_ID: 'com.tiamatbrowser.signin',
    APPLE_TEAM_ID: 'TEAM123456',
    APPLE_KEY_ID: 'KEY1234567',
    APPLE_PRIVATE_KEY: '',
    APPLE_TOKEN_URL: 'https://apple.test/token',
    RESEND_API_KEY: 're_test',
    RESEND_URL: 'https://resend.test/emails',
    EMAIL_FROM: 'TiamatBrowser <signin@tiamatbrowser.test>',
    EMAIL_DAILY_CAP: '90',
    STATS_HASH_SECRET,
    ...over,
  } as Env & { ACCOUNTS: ReturnType<typeof namespace>; BUDGET: ReturnType<typeof namespace> };
  return env;
}
