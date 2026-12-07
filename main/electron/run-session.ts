/**
 * The session an Assistant run works in. It is in memory (no `persist:` prefix), so nothing a run is given or sets
 * outlives the app, it is emptied before and after each run, and it holds only the logins the person let this run use.
 */
import type { Session } from 'electron';
import { loginScope } from './login-scope.js';
import { hostLib } from '../../host-lib.js';
import { CopiedLogins } from './run-cookies.js';

export const RUN_PARTITION = 'assistant-run';

/** How long a run waits for the run before it to let go of the session. */
const HANDOVER_MS = 5_000;

type Blocker = (ses: Session) => Promise<unknown>;
let loadBlocker: Blocker | null = null;
/** The content blocker the person's own session has, so a run's pages are blocked the same. Set once by the main process at startup. */
export function setRunBlockerLoader(load: Blocker): void {
  loadBlocker = load;
}

/** Origins whose storage a clear must leave alone: the blocker extension keeps its compiled filters there. */
const kept = new WeakMap<Session, string[]>();
const prepared = new WeakMap<Session, Promise<void>>();

/**
 * Gives `ses` what the person's own session has. Electron grants every permission on a session with no handler, so
 * permissions are refused outright here (a run has no one to ask), and a download a page starts is cancelled.
 * `userAgent` is the person's session's own call, loaded here because it reads Electron's version at load.
 */
export function prepareRunSession(ses: Session, userAgent?: (ses: Session) => void): Promise<void> {
  const done = prepared.get(ses);
  if (done) return done;
  const work = (async () => {
    (userAgent ?? hostLib().identity.setSessionUserAgent)(ses);
    ses.setPermissionRequestHandler((contents, permission, callback) => {
      hostLib().permissions.noteRefused(contents, permission);
      callback(false);
    });
    ses.setPermissionCheckHandler(() => false);
    ses.on('will-download', (event) => event.preventDefault());
    await (loadBlocker?.(ses) ?? Promise.resolve()).catch(() => undefined);
    // `URL.origin` of an extension address is the string "null", so the origin is put together by hand.
    kept.set(ses, ses.extensions.getAllExtensions().map((e) => `${new URL(e.url).protocol}//${new URL(e.url).host}`));
  })();
  prepared.set(ses, work);
  return work;
}

/** Empties everything a page can keep in `ses`, the blocker's own storage excepted. */
export async function emptyRunSession(ses: Session): Promise<void> {
  const origins = kept.get(ses) ?? [];
  await ses.clearData(origins.length > 0 ? { excludeOrigins: origins } : {});
  await ses.clearAuthCache();
}

/** The run session, hardened and empty, or an error when it could not be emptied: a run must not start signed in by accident. */
async function emptiedRunSession(ses: Session, userAgent?: (ses: Session) => void): Promise<void> {
  await prepareRunSession(ses, userAgent);
  for (let attempt = 0; ; attempt++) {
    await emptyRunSession(ses);
    if ((await ses.cookies.get({})).length === 0) return;
    if (attempt >= 1) throw new Error('The Assistant could not start signed out: cookies were left in its own session.');
  }
}

/** What one run holds of the run session: ends it, and copies the person's logins in. */
export interface RunSessionLease {
  readonly session: Session;
  /** Copies `url`'s site's logins from the person's session into this run's. Returns how many cookies were written. */
  useLogins(url: string, guarded?: ReadonlySet<string>): Promise<number>;
  /** Empties the session, and lets the next run start. */
  end(): Promise<void>;
}

let current: { released: Promise<void>; release: () => void } | null = null;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Starts a run's hold on the run session: waits for the run before it (at most a few seconds, since an aborted run's
 * window may still be closing), then makes the session empty. `person` is the session whose logins `useLogins` copies.
 */
export async function leaseRunSession(own?: Session, theirs?: Session, userAgent?: (ses: Session) => void): Promise<RunSessionLease> {
  // Loaded here so the pure parts of this file and its tests need no Electron.
  const { session } = own && theirs ? { session: null } : await import('electron');
  const ses = own ?? session!.fromPartition(RUN_PARTITION);
  const person = theirs ?? session!.fromPartition(hostLib().browsing.webPartition);
  if (current) await Promise.race([current.released, sleep(HANDOVER_MS)]);
  let release!: () => void;
  const mine = { released: new Promise<void>((r) => (release = r)), release };
  current = mine;
  await emptiedRunSession(ses, userAgent);
  const copies = new CopiedLogins();
  let ended: Promise<void> | undefined;
  return {
    session: ses,
    useLogins: async (url, guarded) => {
      const scope = loginScope(url, guarded);
      return scope ? copies.copy(person.cookies, ses.cookies, scope.host, url, scope.exact) : 0;
    },
    end: () =>
      (ended ??= (async () => {
        try {
          for (const name of await copies.rotated(ses.cookies).catch(() => [])) console.warn(`[run-session] a site rotated its session token during the run: ${name}`);
          await emptyRunSession(ses);
        } finally {
          mine.release();
          if (current === mine) current = null;
        }
      })()),
  };
}
