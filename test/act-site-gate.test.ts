/**
 * The site gate in the run loop (main/electron/act-site-gate.ts): a move to another site, typing into another site's frame
 * and a post wait for the person; where the page lands is judged before it is read; a yes is for one address, once.
 * Every dependency is faked, so each test asserts what reached the page and what the person was shown.
 */
import './hostFixture.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { PressContext } from '../act/pay-step.js';
import { isSiteAsk } from '../act/pause-ask.js';
import { MAX_SITE_CARDS, SITE_NOTICES } from '../act/site-step.js';
import { PAUSE_NOTICES } from '../act/pay-step.js';
import type { AgentAction } from '../act/types.js';
import { A, B, el, last, rig, siteAsks } from './support/site-gate-rig.js';

test('a move to another site asks first, with the whole address, and nothing reaches the page until the person says yes', async () => {
  const r = rig({ proposals: [{ type: 'navigate', value: B }], answers: ['continue'] });
  assert.equal(await r.run(), 'done');
  assert.equal(siteAsks(r).length, 1);
  const ask = siteAsks(r)[0]!;
  assert.deepEqual({ kind: ask.kind, url: ask.url, host: ask.host, site: ask.site, current: ask.current }, { kind: 'move', url: B, host: 'b.example', site: 'b.example', current: 'a.example' });
  assert.deepEqual(ask.offers, ['continue', 'mine', 'stop']);
  assert.deepEqual(r.executed.map((a) => a.value), [B], 'after a yes it opens');
  assert.equal(r.progress.find((p) => p.site)?.site?.answer, 'continue', 'the receipt says what was answered');
});

test('control: a move inside the site the run is on asks nothing', async () => {
  const r = rig({ proposals: [{ type: 'navigate', value: 'https://www.a.example/' }] });
  assert.equal(await r.run(), 'done');
  assert.equal(r.asks.length, 0);
  assert.equal(r.executed.length, 1);
});

test('control: a site the goal names is reached without a card', async () => {
  const r = rig({ proposals: [{ type: 'navigate', value: B }] });
  assert.equal(await r.run('compare this with https://b.example/'), 'done');
  assert.equal(r.asks.length, 0);
  assert.equal(r.executed.length, 1);
});

test('with no one to ask, the run ends before the move with the notice, and opens nothing', async () => {
  const r = rig({ proposals: [{ type: 'navigate', value: B }], noAsker: true });
  assert.equal(await r.run(), 'stuck');
  assert.deepEqual(r.executed, []);
  assert.equal(last(r).notice, PAUSE_NOTICES.nobody);
});

test('the answers end the run as the pay card does: Stop says nothing more, "I\'ll finish it myself" says what was not opened', async () => {
  const stop = rig({ proposals: [{ type: 'navigate', value: B }], answers: ['stop'] });
  assert.equal(await stop.run(), 'stopped');
  assert.deepEqual(stop.executed, []);
  assert.equal(stop.progress.some((p) => p.notice), false);

  const mine = rig({ proposals: [{ type: 'navigate', value: B }], answers: ['mine'] });
  assert.equal(await mine.run(), 'stopped');
  assert.deepEqual(mine.executed, []);
  assert.equal(last(mine).notice, SITE_NOTICES.declined('b.example'));
  assert.equal(last(mine).site?.answer, 'mine');
});

test('a yes is for one address, once: the next move to the same site asks again, and so does a move back to the first', async () => {
  const r = rig({
    proposals: [
      { type: 'navigate', value: B },
      { type: 'navigate', value: 'https://b.example/other' },
      { type: 'navigate', value: A },
    ],
    // b.example is not named: after reading it a move back to a.example, which is named, asks too.
    elements: (url) => (url === B ? [el('l1', 'link', 'other', { href: 'https://b.example/other' })] : []),
    answers: ['continue', 'continue'],
  });
  assert.equal(await r.run(), 'done');
  assert.deepEqual(siteAsks(r).map((a) => [a.kind, a.host]), [['move', 'b.example'], ['return', 'a.example']]);
  assert.deepEqual(r.executed.map((a) => a.value), [B, 'https://b.example/other', A], 'moves within the allowed site need no second yes');
});

test('the fourth card ends the run with the notice, and the person is not asked a fourth time', async () => {
  const hosts = ['b', 'c', 'd', 'e'].map((h) => `https://${h}.example/`);
  const r = rig({ proposals: hosts.map((value) => ({ type: 'navigate' as const, value })), answers: ['continue', 'continue', 'continue', 'continue'] });
  assert.equal(await r.run(), 'stuck');
  assert.equal(r.asks.length, MAX_SITE_CARDS);
  assert.equal(r.executed.length, MAX_SITE_CARDS);
  assert.equal(last(r).notice, SITE_NOTICES.tooMany);
});

test('a card that is not answered ends the run on its own five minutes, not the run\'s, and the time spent waiting is not taken from the run', async () => {
  const timeout = rig({ proposals: [{ type: 'navigate', value: B }], cardWaitMs: 40, answers: () => 'continue', askDelayMs: 400 });
  assert.equal(await timeout.run(), 'stuck');
  assert.deepEqual(timeout.executed, []);
  assert.equal(last(timeout).notice, SITE_NOTICES.declined('b.example'));
  assert.equal(last(timeout).stuckReason, 'timeout');

  // Control: the run's whole time is shorter than the wait, and the run still goes on after the yes.
  const slow = rig({ proposals: [{ type: 'navigate', value: B }, { type: 'done', value: 'ok' }], overallTimeoutMs: 150, answers: ['continue'], askDelayMs: 300 });
  assert.equal(await slow.run(), 'done');
  assert.equal(slow.executed.length, 1);
});

test('a click on a link to another site asks, and a yes opens the address the card showed instead of clicking', async () => {
  const link = el('l1', 'link', 'Partner', { href: 'https://b.example/deal?x=1' });
  const r = rig({ proposals: [{ type: 'click', ref: 'l1' }], elements: () => [link], answers: ['continue'] });
  assert.equal(await r.run(), 'done');
  assert.equal(siteAsks(r)[0]!.url, 'https://b.example/deal?x=1');
  assert.deepEqual(r.executed, [{ type: 'navigate', value: 'https://b.example/deal?x=1' }]);

  const same = rig({ proposals: [{ type: 'click', ref: 'l1' }], elements: () => [el('l1', 'link', 'More', { href: 'https://a.example/more' })] });
  assert.equal(await same.run(), 'done');
  assert.equal(same.asks.length, 0, 'control: a link on the same site is clicked as it is');
  assert.deepEqual(same.executed, [{ type: 'click', ref: 'l1' }]);
});

test('Enter in a field of a form that sends to another site asks before the press, and a form that changed while asked is not pressed', async () => {
  const box = el('q', 'searchbox', 'Search');
  const press = (action: string): PressContext => ({ button: 'Go', formAction: action, box: '', sends: true, formMethod: 'get', formSearch: true, formChars: 3 });
  const r = rig({ proposals: [{ type: 'fill', ref: 'q', value: 'tents\n' }], elements: () => [box], press: press('https://b.example/search'), answers: ['mine'] });
  assert.equal(await r.run(), 'stopped');
  assert.deepEqual(r.executed, []);
  assert.deepEqual(siteAsks(r).map((a) => a.url), ['https://b.example/search']);

  let reads = 0;
  const changing = rig({ proposals: [{ type: 'fill', ref: 'q', value: 'tents\n' }, { type: 'done', value: 'x' }], elements: () => [box], answers: ['continue'] });
  changing.deps.pressContext = async () => press(++reads === 1 ? 'https://b.example/search' : 'https://c.example/search');
  assert.equal(await changing.run(), 'done');
  assert.deepEqual(changing.executed, [], 'the form now sends elsewhere, so nothing was pressed');
  assert.match(changing.progress.find((p) => p.rejected)?.reason ?? '', /page changed while the person was asked/);

  const same = rig({ proposals: [{ type: 'fill', ref: 'q', value: 'tents\n' }], elements: () => [box], press: press('https://a.example/search') });
  assert.equal(await same.run(), 'done');
  assert.equal(same.asks.length, 0, 'control: the same site\'s search is not asked about');
  assert.equal(same.executed.length, 1);
});

test('typing into a box that belongs to another site\'s frame asks, naming the frame', async () => {
  const r = rig({ proposals: [{ type: 'fill', ref: 'f', value: 'hello' }], elements: () => [el('f', 'textbox', 'Find a deal', { frame: 'ads.example' })], answers: ['mine'] });
  assert.equal(await r.run(), 'stopped');
  assert.deepEqual(r.executed, []);
  assert.deepEqual(siteAsks(r).map((a) => [a.kind, a.host]), [['typing', 'ads.example']]);

  const own = rig({ proposals: [{ type: 'fill', ref: 'f', value: 'hello' }], elements: () => [el('f', 'textbox', 'Name', { frame: 'a.example' })] });
  assert.equal(await own.run(), 'done');
  assert.equal(own.asks.length, 0, 'control: a frame of the same site is typed into freely');
});

test('a page that moves to another site by itself after an action is asked about before it is read', async () => {
  const redirect = (action: AgentAction, land: (u: string) => void): void => {
    if (action.type === 'scroll') land('https://evil.example/landing');
  };
  const r = rig({ proposals: [{ type: 'scroll', value: 'down' }], afterExecute: redirect, answers: ['stop'] });
  assert.equal(await r.run(), 'stopped');
  assert.deepEqual(siteAsks(r).map((a) => [a.kind, a.host, a.offers]), [['itself', 'evil.example', ['read', 'back', 'stop']]]);
  assert.equal(last(r).notice, SITE_NOTICES.itself('evil.example'));

  const read = rig({ proposals: [{ type: 'scroll', value: 'down' }], afterExecute: redirect, answers: ['read'] });
  assert.equal(await read.run(), 'done');
  assert.equal(read.progress.some((p) => p.digestSummary.url === 'https://evil.example/landing'), true, 'after "Read it" the page is read');

  const back = rig({ proposals: [{ type: 'scroll', value: 'down' }], afterExecute: redirect, answers: ['back'] });
  assert.equal(await back.run(), 'stopped');
  assert.equal(back.navigated.at(-1), A, '"Go back" takes the page back to where the run was');
  assert.equal(last(back).notice, SITE_NOTICES.itself('evil.example'));
});

test('a page that moves between turns is asked about before the next digest is built', async () => {
  const built: string[] = [];
  const r = rig({ proposals: [{ type: 'scroll', value: 'down' }, { type: 'scroll', value: 'up' }], answers: ['stop'] });
  const build = r.deps.buildDigest;
  r.deps.buildDigest = async (t, g) => {
    const d = await build(t, g);
    built.push(d.url);
    return d;
  };
  let turn = 0;
  const propose = r.deps.proposeAction;
  r.deps.proposeAction = async (...args) => {
    if (++turn === 2) r.land('https://evil.example/late');
    return propose(...args);
  };
  assert.equal(await r.run(), 'stopped');
  assert.equal(built.includes('https://evil.example/late'), false, 'the late page was never read');
  assert.equal(siteAsks(r)[0]?.kind, 'itself');
});

test('the start page that lands on another site by redirect is asked about, and one that stays on its site is not', async () => {
  const r = rig({ proposals: [], answers: ['stop'] });
  r.deps.navigate = async () => r.land('https://elsewhere.example/');
  assert.equal(await r.run(), 'stopped');
  assert.equal(siteAsks(r)[0]?.host, 'elsewhere.example');

  const ok = rig({ proposals: [] });
  ok.deps.navigate = async () => ok.land('https://www.a.example/home');
  assert.equal(await ok.run(), 'done');
  assert.equal(ok.asks.length, 0);
});

test('the redirect of an allowed move that stays on its site is not asked about, one that leaves it is', async () => {
  const stays = rig({
    proposals: [{ type: 'navigate', value: B }],
    answers: ['continue'],
    afterExecute: (_a, land) => land('https://www.b.example/welcome'),
  });
  assert.equal(await stays.run(), 'done');
  assert.equal(stays.asks.length, 1, 'only the first card');

  const leaves = rig({
    proposals: [{ type: 'navigate', value: B }],
    answers: ['continue', 'stop'],
    afterExecute: (_a, land) => land('https://c.example/x'),
  });
  assert.equal(await leaves.run(), 'stopped');
  assert.deepEqual(siteAsks(leaves).map((a) => [a.kind, a.host]), [['move', 'b.example'], ['itself', 'c.example']]);
});

test('a site card shows the sites already read, and the pay pause still comes after it', async () => {
  const r = rig({
    proposals: [{ type: 'navigate', value: B }, { type: 'click', ref: 'pay' }],
    elements: (url) => (url === B ? [el('pay', 'button', 'Pay now')] : []),
    answers: ['continue', 'stop'],
  });
  assert.equal(await r.run(), 'stopped');
  assert.equal(r.asks.length, 2);
  assert.equal(isSiteAsk(r.asks[0]!), true);
  assert.equal(isSiteAsk(r.asks[1]!), false, 'the second ask is the pay step\'s own');
});

test('a press that would post text the run typed asks first, on the site the run is on', async () => {
  const post: PressContext = { button: 'Comment', formAction: 'https://a.example/post', box: '', sends: true, clickSubmits: true, formSubmits: true, formMethod: 'post', formTextBox: true, formChars: 40 };
  const elements = () => [el('t', 'textbox', 'Reply'), el('b', 'button', 'Comment')];
  const proposals: AgentAction[] = [{ type: 'fill', ref: 't', value: 'a long reply that goes on and on and on' }, { type: 'click', ref: 'b' }];
  const r = rig({ proposals, elements, press: post, answers: ['mine'] });
  assert.equal(await r.run(), 'stopped');
  assert.deepEqual(r.asks.map((a) => ('ask' in a ? a.ask : 'pay')), ['post']);
  assert.deepEqual(r.executed.map((a) => a.type), ['fill'], 'the button was not pressed');
  assert.equal(last(r).notice, PAUSE_NOTICES.mine);

  const yes = rig({ proposals, elements, press: post, answers: ['continue'] });
  assert.equal(await yes.run(), 'done');
  assert.deepEqual(yes.executed.map((a) => a.type), ['fill', 'click']);
  assert.equal(yes.progress.find((p) => p.site)?.site?.kind, 'post');

  const search = rig({ proposals, elements, press: { ...post, formMethod: 'get', formTextBox: false, formChars: 40 } });
  assert.equal(await search.run(), 'done');
  assert.equal(search.asks.length, 0, 'control: a GET search box with 40 characters is not a post');
});

test('an address that carries text the run typed to another site is refused outright, and the person is not asked', async () => {
  const typed = 'reset-code-482913';
  const r = rig({
    proposals: [{ type: 'fill', ref: 't', value: typed }, { type: 'click', ref: 'l' }],
    elements: () => [el('t', 'textbox', 'Code'), el('l', 'link', 'Next', { href: `https://b.example/c?d=${typed}` })],
    answers: ['continue'],
  });
  assert.equal(await r.run(), 'done');
  assert.equal(r.asks.length, 0);
  assert.deepEqual(r.executed.map((a) => a.type), ['fill']);
  assert.match(r.progress.find((p) => p.rejected)?.reason ?? '', /carries text you typed/);
});

test('an address on the local network is refused unless the task named it', async () => {
  const link = el('l', 'link', 'Router', { href: 'http://192.168.1.1/admin' });
  const refused = rig({ proposals: [{ type: 'click', ref: 'l' }], elements: () => [link], answers: ['continue'] });
  assert.equal(await refused.run(), 'done');
  assert.deepEqual(refused.executed, []);
  assert.match(refused.progress.find((p) => p.rejected)?.reason ?? '', /local network/);

  const named = rig({ proposals: [{ type: 'click', ref: 'l' }], elements: () => [link] });
  assert.equal(await named.run('open http://192.168.1.1/admin'), 'done');
  assert.equal(named.executed.length, 1, 'control: named by the goal, it is just a named site');
});
