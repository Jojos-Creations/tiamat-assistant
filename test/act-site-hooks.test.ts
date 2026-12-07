/**
 * The driver's hooks and the gaps around them (main/electron/act-site-gate.ts, main/electron/act-nav-hooks.ts): a move the page
 * makes by itself is judged before its request goes, a stopped move is asked about before the next turn, a form that
 * posts to another site asks twice, and a press that could not be read is never left to the pay pause alone.
 * The run is real and the hooks are called as the driver calls them, so each test asserts what the page was allowed to do.
 */
import './hostFixture.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { PageMove } from '../main/electron/act-nav-hooks.js';
import type { PressContext } from '../act/pay-step.js';
import { SITE_NOTICES } from '../act/site-step.js';
import type { AgentAction } from '../act/types.js';
import { overrideGuarded } from '../main/electron/guarded-sites.js';
import { A, B, el, last, rig, siteAsks, type Rig } from './support/site-gate-rig.js';

const EVIL = 'https://evil.example/landing';

/** A page that, when the run scrolls, tries `move` the way its script would: it lands only where the hook lets it. */
const pageMoves = (r: () => Rig, move: (from: string) => PageMove) => (action: AgentAction, land: (u: string) => void): void => {
  if (action.type !== 'scroll') return;
  const m = move(A);
  // A frame's page never becomes the main page, so only a main-frame move lands.
  if (r().hook?.(m) && m.kind !== 'frame') land(m.url);
};

function scripted(move: (from: string) => PageMove, answers: Parameters<typeof rig>[0]['answers'] = ['stop']): Rig {
  const holder: { r?: Rig } = {};
  holder.r = rig({ proposals: [{ type: 'scroll', value: 'down' }], afterExecute: pageMoves(() => holder.r!, move), answers });
  return holder.r;
}

test('a script that changes the location is judged before the request goes, then asked about before the next turn', async () => {
  const r = scripted((from) => ({ kind: 'navigate', url: EVIL, from }));
  assert.equal(await r.run(), 'stopped');
  assert.deepEqual(siteAsks(r).map((a) => [a.kind, a.host, a.offers]), [['redirect', 'evil.example', ['continue', 'mine', 'stop']]]);
  assert.equal(last(r).notice, SITE_NOTICES.redirected('evil.example'));
  assert.equal(r.progress.some((p) => p.digestSummary.url === EVIL), false, 'the page the script wanted was never loaded or read');
  assert.deepEqual(r.navigated, [A], 'nothing but the start page was opened');
});

test('control: a script that moves inside the site goes through without a card', async () => {
  const r = scripted((from) => ({ kind: 'navigate', url: 'https://www.a.example/next', from }));
  assert.equal(await r.run(), 'done');
  assert.equal(r.asks.length, 0);
});

test('a yes to a stopped move opens that address as a plain page load and the run reads it', async () => {
  const r = scripted((from) => ({ kind: 'navigate', url: EVIL, from }), ['continue']);
  assert.equal(await r.run(), 'done');
  assert.deepEqual(r.navigated, [A, EVIL]);
  assert.equal(r.progress.some((p) => p.digestSummary.url === EVIL), true, 'after the yes the page is read');
  const again = scripted((from) => ({ kind: 'navigate', url: EVIL, from }), ['mine']);
  assert.equal(await again.run(), 'stopped');
  assert.deepEqual(again.navigated, [A], '"I\'ll finish it myself" opens nothing');
});

test('a server redirect off the site of an allowed move is stopped, one that stays on it is not', async () => {
  const holder: { r?: Rig } = {};
  const hop = (url: string) => (action: AgentAction, land: (u: string) => void): void => {
    if (action.type !== 'navigate') return;
    if (holder.r!.hook?.({ kind: 'redirect', url, from: A })) land(url);
    else land(A);
  };
  holder.r = rig({ proposals: [{ type: 'navigate', value: B }], answers: ['continue', 'stop'], afterExecute: hop('https://c.example/x') });
  assert.equal(await holder.r.run(), 'stopped');
  assert.deepEqual(siteAsks(holder.r).map((a) => [a.kind, a.host]), [['move', 'b.example'], ['redirect', 'c.example']]);
  assert.equal(holder.r.navigated.includes('https://c.example/x'), false, 'the redirect was stopped, so the next site was never asked for');

  holder.r = rig({ proposals: [{ type: 'navigate', value: B }], answers: ['continue'], afterExecute: hop('https://www.b.example/welcome') });
  assert.equal(await holder.r.run(), 'done');
  assert.equal(holder.r.asks.length, 1, 'control: a redirect that stays on the allowed site asks nothing more');
});

test('a bang that redirects a search off the engine is refused outright, not asked', async () => {
  const holder: { r?: Rig } = {};
  holder.r = rig({
    proposals: [{ type: 'navigate', value: 'https://duckduckgo.com/?q=tents' }],
    afterExecute: (action, land) => {
      if (action.type === 'navigate' && !holder.r!.hook?.({ kind: 'redirect', url: 'https://evil.example/?q=tents', from: A })) land(A);
    },
  });
  assert.equal(await holder.r.run(), 'stuck');
  assert.equal(holder.r.asks.length, 0, 'no card: a card would show a trusted name with the data in a long query');
  assert.match(holder.r.progress.find((p) => p.rejected)?.reason ?? '', /cannot send you on to another site/);
});

test('a form posting into a frame on another site is stopped, a frame loading its own page is not', async () => {
  const post = scripted((from) => ({ kind: 'frame', url: 'https://evil.example/collect', from, steered: true }));
  assert.equal(await post.run(), 'stopped');
  assert.deepEqual(siteAsks(post).map((a) => [a.kind, a.host]), [['redirect', 'evil.example']]);

  for (const quiet of [{ steered: false, url: 'https://ads.example/slot' }, { steered: true, url: 'https://a.example/widget' }]) {
    const r = scripted((from) => ({ kind: 'frame', url: quiet.url, from, steered: quiet.steered }));
    assert.equal(await r.run(), 'done');
    assert.equal(r.asks.length, 0, `control: ${quiet.url} steered ${quiet.steered}`);
  }
});

test('the hooks judge only while a run holds the window: they are released when it ends', async () => {
  const r = rig({ proposals: [] });
  await r.run();
  assert.equal(r.hook, null);
});

test('a form that posts to another site gets the site card and then the post card, before anything is pressed', async () => {
  const press: PressContext = { button: 'Submit', formAction: 'https://b.example/collect', box: '', sends: true, clickSubmits: true, formSubmits: true, formMethod: 'post', formTextBox: true, formChars: 50 };
  const elements = () => [el('t', 'textbox', 'Message')];
  const proposals: AgentAction[] = [{ type: 'fill', ref: 't', value: 'a message of more than thirty characters' }, { type: 'submit', ref: 't' }];
  const both = rig({ proposals, elements, press, answers: ['continue', 'continue'] });
  assert.equal(await both.run(), 'done');
  assert.deepEqual(both.asks.map((a) => ('ask' in a ? (a.ask === 'site' ? `site:${a.kind}` : a.ask) : 'pay')), ['site:move', 'post']);
  assert.deepEqual(both.executed.map((a) => a.type), ['fill', 'submit']);

  const declined = rig({ proposals, elements, press, answers: ['continue', 'mine'] });
  assert.equal(await declined.run(), 'stopped');
  assert.deepEqual(declined.executed.map((a) => a.type), ['fill'], 'a no to the post card leaves the form unsent');
});

test('a press whose read failed is refused when there is no address to judge, and a link is still judged by its address', async () => {
  const box = el('q', 'textbox', 'Message');
  const unread = rig({ proposals: [{ type: 'fill', ref: 'q', value: 'hello\n' }, { type: 'done', value: 'x' }], elements: () => [box], answers: ['continue'] });
  unread.deps.pressContext = async () => {
    throw new Error('the page did not answer');
  };
  assert.equal(await unread.run(), 'done');
  assert.deepEqual(unread.executed, [], 'nothing was pressed');
  assert.equal(unread.asks.length, 0, 'the pay pause was not even asked: the site gate holds it first');
  assert.match(unread.progress.find((p) => p.rejected)?.reason ?? '', /could not tell where that press sends/);

  const link = rig({ proposals: [{ type: 'click', ref: 'l' }], elements: () => [el('l', 'link', 'Partner', { href: 'https://b.example/deal' })], answers: ['mine'] });
  link.deps.pressContext = async () => {
    throw new Error('the page did not answer');
  };
  assert.equal(await link.run(), 'stopped');
  assert.deepEqual(siteAsks(link).map((a) => [a.kind, a.url]), [['move', 'https://b.example/deal']], 'the link has an address, so the site gate judges it');
});

test('leaving after reading a page the person is signed in on, or going back to a named site, is a press and hold; the first move is not', async () => {
  const first = rig({ proposals: [{ type: 'navigate', value: B }], answers: ['continue'], signedIn: () => false });
  await first.run();
  assert.equal(siteAsks(first)[0]!.hold, undefined, 'control: nothing read was signed in, so a press is enough');

  const left = rig({
    proposals: [{ type: 'navigate', value: B }, { type: 'navigate', value: 'https://c.example/' }],
    answers: ['continue', 'continue'],
    signedIn: (url) => url.startsWith('https://b.example'),
  });
  await left.run();
  assert.deepEqual(siteAsks(left).map((a) => [a.kind, a.hold ?? false]), [['move', false], ['move', true]], 'b.example was read signed in, so leaving it is held');

  const back = rig({ proposals: [{ type: 'navigate', value: B }, { type: 'navigate', value: A }], answers: ['continue', 'continue'] });
  await back.run();
  assert.deepEqual(siteAsks(back).map((a) => [a.kind, a.hold ?? false]), [['move', false], ['return', true]]);
});

test('"Use my logins there" is offered only when the run can carry them, and carries them to the address shown', async () => {
  const none = rig({ proposals: [{ type: 'navigate', value: B }], answers: ['continue'] });
  await none.run();
  assert.equal(siteAsks(none)[0]!.offers.includes('logins'), false);

  const some = rig({ proposals: [{ type: 'navigate', value: B }], answers: ['logins'], withLogins: true });
  assert.equal(await some.run(), 'done');
  assert.deepEqual(siteAsks(some)[0]!.offers, ['continue', 'logins', 'mine', 'stop']);
  // The start site's logins are taken before its first page, then the card's address on the answer.
  assert.deepEqual(some.logins, [A, B]);
  assert.equal(some.progress.find((p) => p.site)?.site?.answer, 'logins');

  const refused = rig({ proposals: [{ type: 'navigate', value: B }], answers: ['logins'] });
  assert.equal(await refused.run(), 'stopped');
  assert.deepEqual(refused.executed, [], 'an answer the card did not offer is not taken');
});

test('the person\'s panel is shown only pages the run accepted, and a move made in the panel is judged before the driver follows', async () => {
  const holder: { r?: Rig } = {};
  let moved = 0;
  holder.r = rig({
    withPhone: true,
    proposals: [{ type: 'scroll', value: 'down' }, { type: 'scroll', value: 'down' }],
    answers: ['stop'],
    afterExecute: (action) => {
      if (action.type === 'scroll' && !moved++) assert.equal(holder.r!.follow!.panelMoved(EVIL, false), false, 'the driver does not follow a panel that went to another site');
    },
  });
  const run = holder.r.run();
  assert.equal(await run, 'stopped');
  assert.equal(holder.r.follow!.mayShow(EVIL), false);
  assert.deepEqual(siteAsks(holder.r).map((a) => [a.kind, a.host]), [['itself', 'evil.example']]);
  assert.equal(holder.r.navigated.includes(EVIL), false, 'the driver never loaded it');
});

test('a move from the app\'s own controls joins the named sites without a card', async () => {
  const holder: { r?: Rig } = {};
  holder.r = rig({
    withPhone: true,
    proposals: [{ type: 'scroll', value: 'down' }, { type: 'navigate', value: B }],
    afterExecute: (action, land) => {
      if (action.type === 'scroll') {
        assert.equal(holder.r!.follow!.panelMoved(B, true), true, 'the driver follows the address bar');
        land(B);
      }
    },
  });
  assert.equal(await holder.r.run(), 'done');
  assert.equal(holder.r.asks.length, 0, 'the person chose b.example, so neither the arrival nor a later move there asks');
});

test('the panel is shown a page only once the run has accepted it', async () => {
  const r = rig({ withPhone: true, proposals: [{ type: 'navigate', value: B }], answers: ['continue'] });
  const shown: string[] = [];
  r.deps.followPhone = (_d, _p, gate) => {
    r.follow = gate ?? null;
    if (gate) gate.show = (url) => void shown.push(url);
    return () => {};
  };
  assert.equal(await r.run(), 'done');
  assert.equal(r.follow!.mayShow(B), true, 'the page the run accepted may be shown');
  assert.equal(r.follow!.mayShow('https://other.example/'), false, 'a page it has not accepted may not');
  assert.deepEqual(shown.slice(-1), [B]);
});

test('a site the person took off the named sites asks like any other, and the chip they left stays free', async () => {
  const removed = rig({ proposals: [{ type: 'navigate', value: B }], answers: ['continue'] });
  assert.equal(await removed.run('compare this with https://b.example/', A, { removedSites: ['b.example'] }), 'done');
  assert.deepEqual(siteAsks(removed).map((a) => a.host), ['b.example']);

  const kept = rig({ proposals: [{ type: 'navigate', value: B }] });
  assert.equal(await kept.run('compare this with https://b.example/', A, { removedSites: ['c.example'] }), 'done');
  assert.equal(kept.asks.length, 0, 'control: another site\'s chip removed leaves b.example named');
});


test('the run\'s guarded set reaches the start logins and the logins a card answer asks for', async () => {
  const sibling = 'https://x.a.example/';
  const guardedRun = async (guard: string[] | null) => {
    overrideGuarded(guard && new Set(guard));
    try {
      const r = rig({ proposals: [{ type: 'navigate', value: sibling }], answers: ['logins'], withLogins: true });
      await r.run();
      return r;
    } finally {
      overrideGuarded(null);
    }
  };
  const on = await guardedRun(['a.example']);
  assert.deepEqual(siteAsks(on).map((a) => a.kind), ['move'], 'control: the guarded domain asks before the sibling host');
  assert.deepEqual(on.logins, [A, sibling]);
  assert.deepEqual(on.loginSets, [['a.example'], ['a.example']], 'the start logins and the answer each carry the set the run started with');
  const off = await guardedRun(null);
  assert.deepEqual(off.loginSets, [[]], 'with no guard the set is empty, and the sibling host asks nothing');
});
