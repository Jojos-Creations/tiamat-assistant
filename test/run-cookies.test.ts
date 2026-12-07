/** Which of a person's cookies a run is given for a site, how each is written again, and which rotated ones go back. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CopiedLogins, domainInSite, hostOfSite, setFor, type CookieJar, type JarCookie, type JarSet } from '../main/electron/run-cookies.js';

const cookie = (over: Partial<JarCookie> & { name: string }): JarCookie => ({ value: 'v', domain: '.shop.example', hostOnly: false, path: '/', secure: true, httpOnly: false, sameSite: 'lax', ...over });

/** A jar that holds cookies by name, domain and path, the way the real one does. */
function jar(initial: JarCookie[], refuse: (c: JarSet) => boolean = () => false): CookieJar & { all: () => JarCookie[]; sets: JarSet[] } {
  const held = new Map<string, JarCookie>();
  const key = (c: { name: string; domain?: string; path?: string }) => `${c.name}|${(c.domain ?? '').replace(/^\./, '')}|${c.path ?? '/'}`;
  for (const c of initial) held.set(key(c), c);
  const sets: JarSet[] = [];
  return {
    sets,
    all: () => [...held.values()],
    get: async ({ url }) => {
      if (!url) return [...held.values()];
      const host = new URL(url).hostname;
      return [...held.values()].filter((c) => domainInSite(c.domain, host) || (c.domain ?? '').replace(/^\./, '') === host || host.endsWith(`.${(c.domain ?? '').replace(/^\./, '')}`));
    },
    set: async (d) => {
      if (refuse(d)) throw new Error('refused');
      sets.push(d);
      const host = new URL(d.url).hostname;
      held.set(key({ name: d.name, domain: d.domain ?? host, path: d.path }), {
        name: d.name, value: d.value, domain: d.domain ?? host, hostOnly: d.domain === undefined, path: d.path ?? '/', secure: d.secure ?? false, httpOnly: d.httpOnly ?? false, ...(d.expirationDate !== undefined ? { expirationDate: d.expirationDate } : {}), sameSite: d.sameSite ?? 'unspecified',
      });
    },
  };
}

test('a cookie belongs to a site when its domain is the host or any name under it, and not to a longer name that merely ends the same', () => {
  assert.equal(domainInSite('.shop.example', 'shop.example'), true);
  assert.equal(domainInSite('shop.example', 'shop.example'), true);
  assert.equal(domainInSite('mail.shop.example', 'shop.example'), true);
  assert.equal(domainInSite('.MAIL.Shop.Example', 'shop.example'), true);
  assert.equal(domainInSite('evilshop.example', 'shop.example'), false);
  assert.equal(domainInSite('shop.example.evil.test', 'shop.example'), false);
  assert.equal(domainInSite(undefined, 'shop.example'), false);
  assert.equal(hostOfSite('127.0.0.1:8080'), '127.0.0.1');
  assert.equal(hostOfSite('shop.example'), 'shop.example');
  assert.equal(hostOfSite('[::1]:8080'), '[::1]');
});

test('a cookie is written again with the scheme, domain, path and flags it had, host-only when it was', () => {
  assert.deepEqual(setFor(cookie({ name: 'sid', value: 'x', domain: '.shop.example', expirationDate: 99 })), {
    url: 'https://shop.example/', name: 'sid', value: 'x', domain: '.shop.example', path: '/', secure: true, httpOnly: false, expirationDate: 99, sameSite: 'lax',
  });
  const hostOnly = setFor(cookie({ name: '__Host-t', domain: 'shop.example', hostOnly: true, path: '/', httpOnly: true }));
  assert.equal('domain' in hostOnly, false, 'a host-only cookie is written with no domain, or it would reach every subdomain');
  assert.equal(hostOnly.httpOnly, true);
  assert.equal(setFor(cookie({ name: 'a', secure: false, path: '/app' })).url, 'http://shop.example/app');
});

test('copying takes every cookie of the site, httpOnly ones and its other subdomains included, and nothing of another site', async () => {
  const person = jar([
    cookie({ name: 'sid', httpOnly: true }),
    cookie({ name: 'mail', domain: 'mail.shop.example', hostOnly: true, httpOnly: true }),
    cookie({ name: 'pref' }),
    cookie({ name: 'other', domain: '.other.example' }),
    cookie({ name: 'lookalike', domain: '.evilshop.example' }),
  ]);
  const run = jar([]);
  const copies = new CopiedLogins();
  const written = await copies.copy(person, run, 'shop.example', 'https://www.shop.example/');
  assert.equal(written, 3);
  assert.deepEqual(run.all().map((c) => c.name).sort(), ['mail', 'pref', 'sid']);
  assert.equal(run.all().find((c) => c.name === 'sid')?.httpOnly, true);
  assert.equal(copies.size, 3);
  // The person's own jar is only read.
  assert.equal(person.sets.length, 0);
});

test('a cookie the target jar refuses is one login less and does not fail the copy', async () => {
  const person = jar([cookie({ name: 'good' }), cookie({ name: 'bad' })]);
  const run = jar([], (d) => d.name === 'bad');
  assert.equal(await new CopiedLogins().copy(person, run, 'shop.example', 'https://shop.example/'), 1);
  assert.deepEqual(run.all().map((c) => c.name), ['good']);
});

test('a site that rotates its session token is noticed, and nothing is written to the person\'s jar', async () => {
  const person = jar([cookie({ name: 'sid', value: 'T1', httpOnly: true }), cookie({ name: 'theme', value: 'dark' })]);
  const run = jar([]);
  const copies = new CopiedLogins();
  await copies.copy(person, run, 'shop.example', 'https://shop.example/');
  const before = JSON.stringify(person.all());
  const set = async (name: string, value: string, httpOnly: boolean) => run.set({ url: 'https://shop.example/', name, value, domain: '.shop.example', path: '/', secure: true, httpOnly, sameSite: 'lax' });
  await set('sid', 'T2', true);
  await set('theme', 'light', false);
  await set('planted', 'x', true);
  assert.deepEqual(await copies.rotated(run), ['sid'], 'only a copied server-set cookie that changed counts');
  assert.equal(JSON.stringify(person.all()), before);
  assert.equal(person.sets.length, 0);
});

test('with nothing copied, or nothing changed, nothing is noticed', async () => {
  const person = jar([cookie({ name: 'sid', value: 'T1', httpOnly: true })]);
  const run = jar([]);
  assert.deepEqual(await new CopiedLogins().rotated(run), []);
  const copies = new CopiedLogins();
  await copies.copy(person, run, 'shop.example', 'https://shop.example/');
  assert.deepEqual(await copies.rotated(run), []);
});
