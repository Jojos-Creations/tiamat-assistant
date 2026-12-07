/** The run session's hardening against the person's own, and the order a run takes its logins, uses them and gives the session back. */
import './hostFixture.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Session } from 'electron';
import { leaseRunSession, prepareRunSession, setRunBlockerLoader } from '../main/electron/run-session.js';
import type { JarCookie, JarSet } from '../main/electron/run-cookies.js';
import { startRun } from '../main/electron/act-service.js';
import type { RunDeps } from '../main/electron/act-run-types.js';
import type { ActionDigest } from '../act/types.js';

const ua = (ses: { calls: string[] }) => () => void ses.calls.push('setUserAgent');

type Call = string;
/** A session that records the calls made on it and holds cookies like the real one's jar. */
function fakeSession(cookies: JarCookie[] = [], over: { clearLeavesCookies?: boolean } = {}) {
  const calls: Call[] = [];
  const held = [...cookies];
  const handlers: Record<string, (...a: unknown[]) => void> = {};
  const ses = {
    calls,
    held,
    handlers,
    setUserAgent: () => void calls.push('setUserAgent'),
    setPermissionRequestHandler: (h: (...a: unknown[]) => void) => void (calls.push('setPermissionRequestHandler'), (handlers.permission = h)),
    setPermissionCheckHandler: (h: (...a: unknown[]) => boolean) => void (calls.push('setPermissionCheckHandler'), (handlers.check = h as never)),
    on: (event: string, h: (...a: unknown[]) => void) => void (calls.push(`on:${event}`), (handlers[event] = h)),
    extensions: { loadExtension: async () => void calls.push('extensions.loadExtension'), getAllExtensions: () => [{ url: 'chrome-extension://abc/' }] },
    clearData: async (o?: { excludeOrigins?: string[] }) => {
      calls.push(`clearData:${JSON.stringify(o ?? {})}`);
      if (!over.clearLeavesCookies) held.length = 0;
    },
    clearAuthCache: async () => void calls.push('clearAuthCache'),
    cookies: {
      get: async (f: { url?: string } = {}) => (f.url ? held.filter((c) => (c.domain ?? '').replace(/^\./, '') === new URL(f.url).hostname) : [...held]),
      set: async (d: JarSet) => void held.push({ name: d.name, value: d.value, domain: d.domain ?? new URL(d.url).hostname, hostOnly: d.domain === undefined, path: d.path ?? '/', httpOnly: d.httpOnly ?? false, secure: d.secure ?? false }),
    },
  };
  return ses as typeof ses & Session;
}

/** What each hardening call the person's own session gets does to a session. The Browser holds the half that reads its own source for the list. */
const WEB_CALLS: Record<string, string> = {
  'loadUBlockOrigin(ses': 'extensions.loadExtension',
  'setSessionUserAgent(ses': 'setUserAgent',
  'installSitePermissionPrompts(ses': 'setPermissionRequestHandler',
  'webSession: ses': 'on:will-download',
};

/** The hardening each session's calls make, named alike, and the names `web` has that `run` lacks. */
export const missingFrom = (web: readonly string[], run: readonly string[]): string[] => web.filter((w) => !run.includes(w));

test('the run session makes every hardening call the person\'s session gets, and one it does not make is reported', async () => {
  const ses = fakeSession();
  setRunBlockerLoader((s) => (s as unknown as { extensions: { loadExtension: () => Promise<void> } }).extensions.loadExtension());
  await prepareRunSession(ses, ua(ses));
  const runCalls = ses.calls.filter((c) => !c.startsWith('clearData'));
  assert.deepEqual(missingFrom(Object.values(WEB_CALLS).filter((v) => v !== 'setPermissionRequestHandler').concat('setPermissionRequestHandler'), runCalls), []);
  // Negative control: a person's-session call with no counterpart is reported.
  assert.deepEqual(missingFrom([...Object.values(WEB_CALLS), 'setSpellCheckerLanguages'], runCalls), ['setSpellCheckerLanguages']);
});

test('the run session refuses every permission, cancels every download, and tells the run what a page was refused', async () => {
  const ses = fakeSession();
  setRunBlockerLoader(async () => undefined);
  await prepareRunSession(ses, ua(ses));
  let granted: boolean | null = null;
  ses.handlers.permission!({ id: 7 }, 'geolocation', (ok: boolean) => (granted = ok));
  assert.equal(granted, false);
  for (const p of ['fullscreen', 'clipboard-sanitized-write', 'media']) assert.equal((ses.handlers.check as unknown as (c: null, p: string) => boolean)(null, p), false, p);
  let prevented = false;
  ses.handlers['will-download']!({ preventDefault: () => (prevented = true) });
  assert.equal(prevented, true);
});

test('preparing the same session twice hardens it once', async () => {
  const ses = fakeSession();
  setRunBlockerLoader(async () => undefined);
  await Promise.all([prepareRunSession(ses, ua(ses)), prepareRunSession(ses, ua(ses))]);
  assert.equal(ses.calls.filter((c) => c === 'setUserAgent').length, 1);
});

test('a lease empties the session first and again at the end, leaving the blocker\'s own storage alone', async () => {
  const ses = fakeSession([{ name: 'old', value: 'x', domain: 'a.test' }]);
  setRunBlockerLoader(async () => undefined);
  const lease = await leaseRunSession(ses, fakeSession(), ua(ses));
  assert.equal(ses.held.length, 0, 'a cookie left from before is gone before the run starts');
  const clears = ses.calls.filter((c) => c.startsWith('clearData'));
  assert.deepEqual(clears, [`clearData:${JSON.stringify({ excludeOrigins: ['chrome-extension://abc'] })}`]);
  ses.held.push({ name: 'sid', value: 'y', domain: 'a.test' });
  await lease.end();
  await lease.end();
  assert.equal(ses.held.length, 0);
  assert.equal(ses.calls.filter((c) => c.startsWith('clearData')).length, 2, 'ending twice empties once');
});

test('a run does not start signed out when the session could not be emptied', async () => {
  const ses = fakeSession([{ name: 'stuck', value: 'x', domain: 'a.test' }], { clearLeavesCookies: true });
  setRunBlockerLoader(async () => undefined);
  await assert.rejects(leaseRunSession(ses, fakeSession(), ua(ses)), /could not start signed out/);
});

test('logins are copied from the person\'s session into the run\'s and and never the other way', async () => {
  const person = fakeSession([{ name: 'sid', value: 'T1', domain: '.a.test', hostOnly: false, path: '/', httpOnly: true }, { name: 'b', value: 'x', domain: '.b.test', hostOnly: false, path: '/' }]);
  const ses = fakeSession();
  setRunBlockerLoader(async () => undefined);
  const lease = await leaseRunSession(ses, person, ua(ses));
  assert.equal(await lease.useLogins('http://a.test/'), 1);
  assert.deepEqual(ses.held.map((c) => c.name), ['sid']);
  assert.equal(await lease.useLogins('not an address'), 0);
  await lease.end();
  assert.deepEqual(person.held.map((c) => c.value).sort(), ['T1', 'x']);
});

test('a lease given the run\'s guarded set copies only the exact host\'s logins, host-only, and the whole domain without it', async () => {
  const person = fakeSession([
    { name: 'mail', value: 'm', domain: 'mail.google.com', hostOnly: true, path: '/' },
    { name: 'script', value: 's', domain: 'script.google.com', hostOnly: true, path: '/' },
  ]);
  setRunBlockerLoader(async () => undefined);
  const guardedRun = fakeSession();
  const lease = await leaseRunSession(guardedRun, person, ua(guardedRun));
  assert.equal(await lease.useLogins('https://mail.google.com/u/0/', new Set(['google.com'])), 1);
  assert.deepEqual(guardedRun.held.map((c) => `${c.name}@${c.domain}:${c.hostOnly}`), ['mail@mail.google.com:true']);
  await lease.end();
  const open = fakeSession();
  const plain = await leaseRunSession(open, person, ua(open));
  assert.equal(await plain.useLogins('https://mail.google.com/u/0/'), 2, 'control: without the set the whole domain is copied');
  await plain.end();
});

test('the next run waits for the run before it to give the session back', async () => {
  const ses = fakeSession();
  setRunBlockerLoader(async () => undefined);
  const first = await leaseRunSession(ses, fakeSession(), ua(ses));
  let second = false;
  const next = leaseRunSession(ses, fakeSession(), ua(ses)).then((l) => ((second = true), l));
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(second, false, 'the second run has not started while the first holds the session');
  await first.end();
  await (await next).end();
  assert.equal(second, true);
});

const DIGEST: ActionDigest = { url: 'https://forum.example.net/t/1', title: 'Thread', excerpt: 'text', elements: [] };

test('a run takes the logins of its start site and the sites its goal names before its first page loads, and no others', async () => {
  const order: string[] = [];
  const d: RunDeps = {
    openTarget: () => ({ webContents: {} as never, shared: false }),
    useLogins: async (_t, url) => void order.push(`logins ${url}`),
    navigate: async (_t, url) => void order.push(`navigate ${url}`),
    buildDigest: async () => DIGEST,
    proposeAction: async () => ({ type: 'done', value: 'ok' }),
    executeAction: async () => {},
    destroy: () => void order.push('destroy'),
  };
  await startRun('compare with https://shop.example.org/cart', 'https://forum.example.net/t/1', () => {}, d);
  assert.deepEqual(order, ['logins https://forum.example.net/t/1', 'logins https://shop.example.org/cart', 'navigate https://forum.example.net/t/1', 'destroy']);
  order.length = 0;
  await startRun('find tents', 'https://duckduckgo.com/', () => {}, d);
  assert.deepEqual(order, ['navigate https://duckduckgo.com/', 'destroy'], 'a run from the search engine carries no cookies in');
});
