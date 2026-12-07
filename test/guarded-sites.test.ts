/** The guarded list the Assistant add-on keeps: saved, cleaned on load, snapshotted for a run, and cleared with the add-on. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { currentGuarded, guardedSites, installGuardedStore, overrideGuarded } from '../main/electron/guarded-sites.js';
import { CopiedLogins, type CookieJar, type JarCookie, type JarSet } from '../main/electron/run-cookies.js';

function memory(initial: unknown) {
  const saves: string[][] = [];
  installGuardedStore({ load: () => initial, save: (l) => void saves.push([...l]) });
  return saves;
}

test('add and remove save the list, and the list comes back cleaned on the next load', () => {
  const saves = memory(['google.com', 'mail.google.com', 7]);
  assert.deepEqual(guardedSites.list(), ['google.com']);
  assert.deepEqual(guardedSites.add('https://acme.atlassian.net/wiki'), ['google.com', 'atlassian.net']);
  assert.deepEqual(guardedSites.add('atlassian.net'), ['google.com', 'atlassian.net'], 'the same domain twice is one entry');
  assert.deepEqual(guardedSites.remove('script.google.com'), ['atlassian.net']);
  assert.deepEqual(guardedSites.remove('google.com'), ['atlassian.net'], 'removing what is not there changes nothing');
  assert.deepEqual(saves, [['google.com', 'atlassian.net'], ['atlassian.net']], 'only a real change is written');
  assert.throws(() => guardedSites.add('localhost'), /not a site/);
  assert.throws(() => guardedSites.add({}), /not a site/);
});

test('a run reads a snapshot: a later change does not move the rule it started with, and the bench list wins while set', () => {
  memory([]);
  assert.equal(currentGuarded().size, 0);
  guardedSites.add('google.com');
  const snapshot = currentGuarded();
  guardedSites.remove('google.com');
  assert.deepEqual([...snapshot], ['google.com']);
  assert.equal(currentGuarded().size, 0);
  overrideGuarded(new Set(['office.com']));
  assert.deepEqual([...currentGuarded()], ['office.com']);
  overrideGuarded(null);
  assert.equal(currentGuarded().size, 0);
});

test('clear forgets the list and saves it empty', () => {
  const saves = memory(['google.com']);
  guardedSites.clear();
  assert.deepEqual(guardedSites.list(), []);
  assert.deepEqual(saves.at(-1), []);
});

const cookie = (name: string, domain: string, hostOnly: boolean): JarCookie => ({ name, value: `${name}-v`, domain, hostOnly, path: '/', secure: true });
function jar(all: JarCookie[]): { jar: CookieJar; written: JarSet[] } {
  const written: JarSet[] = [];
  return {
    written,
    jar: {
      get: async (f) => (f.url ? all.filter((c) => c.hostOnly ? new URL(f.url!).hostname === c.domain : new URL(f.url!).hostname.endsWith(c.domain!.replace(/^\./, ''))) : all),
      set: async (d) => void written.push(d),
    },
  };
}

test('login copy for one host of a guarded domain: its own cookies and the ones its request carries, each host-only, none of a sibling', async () => {
  const all = [cookie('mail', 'mail.google.com', true), cookie('script', 'script.google.com', true), cookie('sid', '.google.com', false), cookie('deep', 'x.mail.google.com', true)];
  const from = jar(all);
  const to = jar([]);
  const copies = new CopiedLogins();
  const n = await copies.copy(from.jar, to.jar, 'mail.google.com', 'https://mail.google.com/u/0/', true);
  assert.equal(n, 2);
  assert.deepEqual(to.written.map((w) => w.name).sort(), ['mail', 'sid']);
  for (const w of to.written) {
    assert.equal(w.domain, undefined, `${w.name} is host-only`);
    assert.match(w.url, /^https:\/\/mail\.google\.com\//);
  }
  // Positive control: the whole-domain copy of the same jar takes every cookie under google.com.
  const whole = jar([]);
  assert.equal(await new CopiedLogins().copy(from.jar, whole.jar, 'google.com', 'https://mail.google.com/u/0/'), 4);
});

test('a copied host-only cookie that the run later changes is still noticed as rotated', async () => {
  const sid = { ...cookie('sid', '.google.com', false), httpOnly: true };
  const copies = new CopiedLogins();
  await copies.copy(jar([sid]).jar, jar([]).jar, 'mail.google.com', 'https://mail.google.com/', true);
  const inRun = { get: async () => [{ ...sid, domain: 'mail.google.com', hostOnly: true, value: 'rotated' }], set: async () => {} } as CookieJar;
  assert.deepEqual(await copies.rotated(inRun), ['sid']);
});

test('login scope follows the set it is given, so a run keeps the rule it started with', async () => {
  const { loginScope } = await import('../main/electron/login-scope.js');
  const url = 'https://mail.google.com/u/0/';
  assert.deepEqual(loginScope(url, new Set(['google.com'])), { host: 'mail.google.com', exact: true });
  assert.deepEqual(loginScope(url, new Set()), { host: 'google.com', exact: false });
  assert.deepEqual(loginScope(url), { host: 'google.com', exact: false });
  assert.equal(loginScope('about:blank', new Set(['google.com'])), null);
});
