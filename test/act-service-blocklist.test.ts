/**
 * The acting loop's blocklist guard, with every dependency faked: a destination on a list ends the run with the
 * 'blocked' wall before the page is touched, the adult list yields to the adventure's switch, and a quiet filter
 * outage is announced rather than hidden.
 */
import './hostFixture.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startRun } from '../main/electron/act-service.js';
import type { RunDeps, RunProgress } from '../main/electron/act-run-types.js';
import { matchHost, type HostListSource } from './support/blocklist-lookup.js';
import { clampDigest } from '../act/digest.js';
import type { ActionDigest, AgentAction } from '../act/types.js';
import type { WallEvent } from '../main/electron/actuate-walls.js';

const FAKE_WEBCONTENTS = {} as unknown as import('electron').WebContents;

const SOURCES: HostListSource[] = [
  { list: 'malware', source: 'URLhaus', hosts: new Set(['malware.example']) },
  { list: 'phishing', source: 'OpenPhish', hosts: new Set(['phish.example']) },
  { list: 'adult', source: 'Steven Black hosts (porn only)', hosts: new Set(['adult.example']) },
];

function digestAt(url: string, links: { ref: string; href?: string }[] = []): ActionDigest {
  return {
    url,
    title: 'page',
    excerpt: '',
    elements: links.map((l) => ({ ref: l.ref, role: 'link', name: l.ref, visible: true, enabled: true, ...(l.href ? { href: l.href } : {}) })),
  };
}

interface Harness {
  deps: RunDeps;
  navigated: string[];
  executed: AgentAction[];
  walls: WallEvent[];
  lookups: { url: string; allowAdult: boolean }[];
  setLanded(url: string): void;
}

function harness(opts: {
  start?: string;
  propose: (turn: number) => AgentAction;
  digest?: (turn: number) => ActionDigest;
  adultAvailable?: boolean;
  sources?: readonly HostListSource[];
}): Harness {
  let landed = opts.start ?? 'https://fine.example/';
  let turn = 0;
  const h: Harness = {
    navigated: [],
    executed: [],
    walls: [],
    lookups: [],
    setLanded: (u) => {
      landed = u;
    },
    deps: undefined as unknown as RunDeps,
  };
  h.deps = {
    openTarget: () => ({ webContents: FAKE_WEBCONTENTS, shared: false }),
    navigate: async (_t, url) => {
      h.navigated.push(url);
      landed = url;
    },
    buildDigest: async () => (opts.digest ? opts.digest(turn) : digestAt(landed)),
    proposeAction: async () => opts.propose(++turn),
    executeAction: async (_t, action) => {
      h.executed.push(action);
      if (action.type === 'navigate') landed = action.value!;
    },
    destroy: () => {},
    currentUrl: () => landed,
    emitWall: (e) => h.walls.push(e),
    checkUrl: async (url, o) => {
      h.lookups.push({ url, allowAdult: o.allowAdult });
      return matchHost(opts.sources ?? SOURCES, url, { allowAdult: o.allowAdult });
    },
    adultFilterAvailable: () => opts.adultAvailable ?? true,
    // These runs move between made-up sites to reach a list, so a card for another site is answered yes: the lists are what is under test.
    askPerson: async () => 'continue',
  };
  return h;
}

/** The lookup the Browser lends, as test/support/blocklist-lookup.ts copies it: what a fake that drifted from it would get wrong. */
test('the lookup the runs are given takes only http and https pages, and a list entry that is a bare top-level domain matches nothing under it', () => {
  const list = (...hosts: string[]): HostListSource[] => [{ list: 'malware', source: 'URLhaus', hosts: new Set(hosts) }];
  assert.equal(matchHost(list('malware.example'), 'https://www.malware.example/x')?.host, 'www.malware.example', 'positive control: a parent domain on the list matches');
  for (const url of ['ftp://malware.example/x', 'file://malware.example/x', 'mailto:a@malware.example', 'javascript:void(0)', 'malware.example', '']) {
    assert.equal(matchHost(list('malware.example'), url), null, `${url} is not a web page`);
  }
  assert.equal(matchHost(list('example'), 'https://shop.example/'), null, 'a bare top-level domain entry blocks no host under it');
  assert.equal(matchHost(list('example'), 'http://example/')?.host, 'example', 'a host that is only that label is the entry itself');
  assert.equal(matchHost(list('shop.example'), 'https://example/'), null, 'an entry for a subdomain does not block its parent');
  assert.equal(matchHost(list('malware.example'), 'https://MALWARE.example./x')?.host, 'malware.example', 'the host is lowercased and loses a trailing dot');
  assert.equal(matchHost(list('203.0.113.9'), 'http://203.0.113.9/')?.host, '203.0.113.9');
  assert.equal(matchHost(list('113.9'), 'http://203.0.113.9/'), null, 'an address has no parent domains');
  assert.equal(matchHost(list('2001:db8::1'), 'http://[2001:db8::1]/')?.host, '2001:db8::1', 'an IPv6 host is matched without its brackets');
});

test('a list that holds only a top-level domain does not end a run on a site under it', async () => {
  const sources: HostListSource[] = [{ list: 'malware', source: 'URLhaus', hosts: new Set(['example']) }];
  const h = harness({ propose: () => ({ type: 'done' }), sources });
  const result = await startRun('goal', 'https://shop.example/', collect().onProgress, h.deps);
  assert.equal(result, 'done');
  assert.deepEqual(h.walls, []);
  const named = harness({ propose: () => ({ type: 'done' }), sources: [{ list: 'malware', source: 'URLhaus', hosts: new Set(['shop.example']) }] });
  assert.equal(await startRun('goal', 'https://shop.example/', collect().onProgress, named.deps), 'stuck', 'positive control: the same site named in full is blocked');
  assert.equal(named.walls.length, 1);
});

const collect = () => {
  const events: RunProgress[] = [];
  return { events, onProgress: (p: RunProgress) => events.push(p) };
};

test('a navigate to a listed host ends the run with the blocked wall, and the page is never navigated to', async () => {
  // A link on the page, so the address check lets the navigate through to the block list.
  const h = harness({ propose: () => ({ type: 'navigate', value: 'https://www.malware.example/dl' }), digest: () => digestAt('https://fine.example/', [{ ref: 'l1', href: 'https://www.malware.example/dl' }]) });
  const { events, onProgress } = collect();
  const result = await startRun('goal', 'https://fine.example/', onProgress, h.deps);
  assert.equal(result, 'stuck');
  assert.deepEqual(h.executed, [], 'executeAction never ran the navigation');
  assert.deepEqual(h.navigated, ['https://fine.example/'], 'only the start page was loaded');
  assert.equal(h.walls.length, 1);
  assert.deepEqual(h.walls[0], { type: 'wall-detected', kind: 'blocked', reason: 'malware list: www.malware.example', url: 'https://www.malware.example/dl' });
  const last = events.at(-1)!;
  assert.equal(last.stuckReason, 'blocked');
  assert.match(last.error ?? '', /Blocked: malware list: www\.malware\.example \(URLhaus\)/);
  assert.equal(last.action?.type, 'navigate');
});

test('a start URL on a list is refused before anything loads', async () => {
  const h = harness({ propose: () => ({ type: 'done' }) });
  const { events, onProgress } = collect();
  const result = await startRun('goal', 'https://phish.example/login', onProgress, h.deps);
  assert.equal(result, 'stuck');
  assert.deepEqual(h.navigated, []);
  assert.equal(h.walls[0]?.type === 'wall-detected' && h.walls[0].reason, 'phishing list: phish.example');
  assert.equal(events.at(-1)?.stuckReason, 'blocked');
});

test('Enter or Space pressed on a link whose href is listed is refused before the key is sent, like the click it amounts to', async () => {
  for (const value of ['Enter', 'Space']) {
    const blocked = harness({
      propose: () => ({ type: 'press', ref: 'bad', value }),
      digest: () => digestAt('https://fine.example/', [{ ref: 'bad', href: 'https://malware.example/x' }]),
    });
    assert.equal(await startRun('goal', 'https://fine.example/', () => {}, blocked.deps), 'stuck', value);
    assert.deepEqual(blocked.executed, [], `${value} was never sent`);
    assert.equal(blocked.walls.length, 1, `${value} raised the blocked wall`);
  }
});

test('the screenshot-assisted retry refuses an Enter on a listed link too, before the key is sent', async () => {
  const blocked = harness({
    propose: () => ({ type: 'stuck' }),
    digest: () => digestAt('https://fine.example/', [{ ref: 'bad', href: 'https://malware.example/x' }]),
  });
  blocked.deps.checkScreenshotPermission = async () => true;
  blocked.deps.captureAnnotatedScreenshot = async () => ({ base64: 'ZmFrZQ==', labels: [] });
  blocked.deps.proposeActionWithScreenshot = async () => ({ type: 'press', ref: 'bad', value: 'Enter' });
  await startRun('goal', 'https://fine.example/', () => {}, blocked.deps);
  assert.deepEqual(blocked.executed, [], 'Enter was never sent');
  assert.equal(blocked.walls.length, 1, 'the blocked wall was raised');
});

test('a click on a link whose href is listed is refused; the same click on a clean link goes through', async () => {
  const blocked = harness({
    propose: () => ({ type: 'click', ref: 'bad' }),
    digest: () => digestAt('https://fine.example/', [{ ref: 'bad', href: 'https://malware.example/x' }, { ref: 'ok', href: 'https://fine.example/y' }]),
  });
  assert.equal(await startRun('goal', 'https://fine.example/', () => {}, blocked.deps), 'stuck');
  assert.deepEqual(blocked.executed, [], 'the click never happened');
  assert.equal(blocked.walls.length, 1);

  let turn = 0;
  const clean = harness({
    propose: () => (++turn === 1 ? { type: 'click', ref: 'ok' } : { type: 'done' }),
    digest: () => digestAt('https://fine.example/', [{ ref: 'ok', href: 'https://fine.example/y' }]),
  });
  assert.equal(await startRun('goal', 'https://fine.example/', () => {}, clean.deps), 'done');
  assert.equal(clean.executed.length, 1, 'positive control: a clean link is clicked');
  assert.deepEqual(clean.walls, []);
});

test('the digest as production builds it (clamped from the page script\'s JSON) still carries href, so a listed destination is refused before the click', async () => {
  const raw = JSON.stringify({
    url: 'https://spoofed.example/',
    title: 'page',
    excerpt: '',
    elements: [
      { ref: 'e1', role: 'link', name: 'bad', visible: true, enabled: true, href: 'https://malware.example/x' },
      { ref: 'e2', role: 'link', name: 'ok', visible: true, enabled: true, href: 'https://fine.example/y' },
    ],
  });
  const h = harness({
    propose: () => ({ type: 'click', ref: 'e1' }),
    digest: () => clampDigest(raw, 'https://fine.example/'),
  });
  assert.equal(await startRun('g', 'https://fine.example/', () => {}, h.deps, undefined, {}), 'stuck');
  assert.deepEqual(h.executed, [], 'the click never happened');
  let turn = 0;
  const clean = harness({
    propose: () => (++turn === 1 ? { type: 'click', ref: 'e2' } : { type: 'done' }),
    digest: () => clampDigest(raw, 'https://fine.example/'),
  });
  await startRun('g', 'https://fine.example/', () => {}, clean.deps, undefined, {});
  assert.equal(clean.executed.length, 1, 'positive control: the clean link is clicked');
});

test('a redirect that lands on a listed host after the click ends the run', async () => {
  const h = harness({
    propose: () => ({ type: 'click', ref: 'go' }),
    digest: () => digestAt('https://fine.example/', [{ ref: 'go', href: 'https://fine.example/redirector' }]),
  });
  const executeOriginal = h.deps.executeAction;
  h.deps.executeAction = async (t, a) => {
    await executeOriginal(t, a);
    h.setLanded('https://malware.example/landing');
  };
  const { events, onProgress } = collect();
  assert.equal(await startRun('goal', 'https://fine.example/', onProgress, h.deps), 'stuck');
  assert.equal(h.executed.length, 1, 'the click ran (the redirect is only known afterwards)');
  assert.equal(h.walls[0]?.type === 'wall-detected' && h.walls[0].reason, 'malware list: malware.example');
  assert.equal(events.at(-1)?.stuckReason, 'blocked');
});

test('a start page that redirects onto a listed host is caught after the navigation', async () => {
  // The digest keeps reporting a clean URL, so only the check right after the navigation can see the redirect.
  const h = harness({ propose: () => ({ type: 'done' }), digest: () => digestAt('https://fine.example/') });
  h.deps.navigate = async (_t, url) => {
    h.navigated.push(url);
    h.setLanded('https://adult.example/');
  };
  assert.equal(await startRun('goal', 'https://fine.example/', () => {}, h.deps), 'stuck');
  assert.equal(h.walls[0]?.type === 'wall-detected' && h.walls[0].reason, 'adult list: adult.example');
});

test('the adult list blocks by default and is skipped when the run allows adult sites', async () => {
  const off = harness({ propose: () => ({ type: 'navigate', value: 'https://adult.example/' }) });
  assert.equal(await startRun('goal', 'https://fine.example/', () => {}, off.deps), 'stuck');
  assert.deepEqual(off.executed, []);
  assert.equal(off.walls[0]?.type === 'wall-detected' && off.walls[0].reason, 'adult list: adult.example');
  assert.ok(off.lookups.every((l) => l.allowAdult === false));

  let turn = 0;
  const on = harness({ propose: () => (++turn === 1 ? { type: 'navigate', value: 'https://adult.example/' } : { type: 'done' }) });
  assert.equal(await startRun('goal', 'https://fine.example/', () => {}, on.deps, undefined, { allowAdult: true }), 'done');
  assert.equal(on.executed.length, 1, 'the navigation ran');
  assert.deepEqual(on.walls, []);
  assert.ok(on.lookups.every((l) => l.allowAdult === true), 'the option reached the check');
});

test('allowing adult sites does not lift a malware or phishing hit', async () => {
  const h = harness({ propose: () => ({ type: 'navigate', value: 'https://phish.example/' }) });
  assert.equal(await startRun('goal', 'https://fine.example/', () => {}, h.deps, undefined, { allowAdult: true }), 'stuck');
  assert.equal(h.walls[0]?.type === 'wall-detected' && h.walls[0].reason, 'phishing list: phish.example');
});

test('with no adult list ever loaded the run proceeds but its first event says adult filtering is unavailable', async () => {
  const h = harness({ propose: () => ({ type: 'done' }), adultAvailable: false });
  const { events, onProgress } = collect();
  assert.equal(await startRun('goal', 'https://fine.example/', onProgress, h.deps), 'done');
  assert.match(events[0]!.notice ?? '', /Adult-site filtering is unavailable/);
  assert.equal(events[0]!.turn, 0);

  const allowed = harness({ propose: () => ({ type: 'done' }), adultAvailable: false });
  const second = collect();
  await startRun('goal', 'https://fine.example/', second.onProgress, allowed.deps, undefined, { allowAdult: true });
  assert.ok(second.events.every((e) => !e.notice), 'nothing to warn about when adult sites are allowed anyway');

  const loaded = harness({ propose: () => ({ type: 'done' }), adultAvailable: true });
  const third = collect();
  await startRun('goal', 'https://fine.example/', third.onProgress, loaded.deps);
  assert.ok(third.events.every((e) => !e.notice), 'and no warning when the list is there');
});

test('a run with no blocklist wired in behaves as before', async () => {
  const h = harness({ propose: () => ({ type: 'navigate', value: 'https://malware.example/' }) });
  delete h.deps.checkUrl;
  delete h.deps.adultFilterAvailable;
  let turn = 0;
  h.deps.proposeAction = async () => (++turn === 1 ? { type: 'navigate', value: 'https://malware.example/' } : { type: 'done' });
  const { events, onProgress } = collect();
  assert.equal(await startRun('goal', 'https://fine.example/', onProgress, h.deps), 'done');
  assert.ok(events.every((e) => !e.notice && e.stuckReason !== 'blocked'));
});

// ---- guards that only one path can reach ----

const CLEAN_LINK_DIGEST = digestAt('https://fine.example/', [{ ref: 'ok', href: 'https://fine.example/y' }]);

/** Makes the harness's first proposal "stuck" so the run reaches the screenshot-assisted last-chance turn, which proposes `fallback`. */
function withFallbackTurn(h: Harness, fallback: AgentAction): void {
  h.deps.checkScreenshotPermission = async () => true;
  h.deps.captureAnnotatedScreenshot = async () => ({ base64: 'ZmFrZQ==', labels: [] });
  h.deps.proposeActionWithScreenshot = async () => fallback;
}

test('the per-turn digest URL check catches a page that moved to a listed host while the run was not looking', async () => {
  let turn = 0;
  // currentUrl keeps answering the old page, so neither the after-action check nor any destination check can see it.
  const h = harness({
    propose: () => (++turn === 1 ? { type: 'click', ref: 'ok' } : { type: 'done' }),
    digest: (t) => (t >= 1 ? digestAt('https://malware.example/landing') : CLEAN_LINK_DIGEST),
  });
  h.deps.currentUrl = () => 'https://fine.example/';
  const { events, onProgress } = collect();
  assert.equal(await startRun('goal', 'https://fine.example/', onProgress, h.deps), 'stuck');
  assert.equal(turn, 1, 'the model was never asked about the listed page');
  assert.equal(h.walls[0]?.type === 'wall-detected' && h.walls[0].reason, 'malware list: malware.example');
  assert.equal(events.at(-1)?.stuckReason, 'blocked');
});

test('the last-chance screenshot turn is guarded too: a listed destination is refused before it runs, and a landing on one is caught after', async () => {
  // Heading to a listed host: refused before executeAction.
  const heading = harness({ propose: () => ({ type: 'stuck' }), digest: () => CLEAN_LINK_DIGEST });
  withFallbackTurn(heading, { type: 'navigate', value: 'https://phish.example/' });
  heading.deps.currentUrl = () => 'https://fine.example/';
  assert.equal(await startRun('goal', 'https://fine.example/', () => {}, heading.deps), 'stuck');
  assert.deepEqual(heading.executed, [], 'the fallback navigation never ran');
  assert.equal(heading.walls[0]?.type === 'wall-detected' && heading.walls[0].reason, 'phishing list: phish.example');

  // Landing on a listed host after a clean-looking click: caught after executeAction.
  const landing = harness({ propose: () => ({ type: 'stuck' }), digest: () => CLEAN_LINK_DIGEST });
  withFallbackTurn(landing, { type: 'click', ref: 'ok' });
  const original = landing.deps.executeAction;
  landing.deps.executeAction = async (t, a) => {
    await original(t, a);
    landing.setLanded('https://malware.example/landing');
  };
  const { events, onProgress } = collect();
  assert.equal(await startRun('goal', 'https://fine.example/', onProgress, landing.deps), 'stuck');
  assert.equal(landing.executed.length, 1, 'the click ran; the redirect is only known afterwards');
  assert.equal(landing.walls[0]?.type === 'wall-detected' && landing.walls[0].reason, 'malware list: malware.example');
  assert.equal(events.at(-1)?.stuckReason, 'blocked');

  // Positive control: a clean fallback click runs and raises no wall.
  const clean = harness({ propose: () => ({ type: 'stuck' }), digest: () => CLEAN_LINK_DIGEST });
  withFallbackTurn(clean, { type: 'click', ref: 'ok' });
  assert.equal(await startRun('goal', 'https://fine.example/', () => {}, clean.deps), 'stuck');
  assert.equal(clean.executed.length, 1);
  assert.deepEqual(clean.walls, []);
});
