/** What the person sees and presses on the Assistant's site and post cards, mounted for real. Harness import stays FIRST. */
import { advance, cleanup, click, installFakeBridge, mount, useFakeTimers } from './support/dom-harness.js';
import { dom } from './support/jsdom-globals.js';
import './hostFixture.js';
import { act } from 'react';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import * as React from 'react';
import { PausedOr } from '../renderer/assistant/PauseCard.js';
import { resetPayPauseForTests } from '../renderer/assistant/payPause.js';
import { NamedSitesBox } from '../renderer/NamedSitesBox.js';
import { noteOf } from '../renderer/namedSitesNote.js';
import { guests } from 'tiamat-renderer-host';
import { resetDraftsForTests, setDraftForTests } from '../renderer/assistant/composerDraft.js';
import { ARM_MS, HOLD_MS, postAsk, siteOffers, type SiteAsk } from '../act/site-step.js';
import type { PauseAnswer, PausedAsk } from '../act/pause-ask.js';

let show: ((ask: (PausedAsk & { id: string }) | null) => void) | null = null;
const answered: [string, string][] = [];

afterEach(async () => {
  await cleanup();
  resetPayPauseForTests();
  resetDraftsForTests();
  guests.clear();
  show = null;
  answered.length = 0;
});

const site = (o: Partial<SiteAsk> = {}): SiteAsk => ({ ask: 'site', kind: 'move', url: 'https://www.peakgear.co.uk/boots/ridgeline-2?size=44&ref=t', host: 'www.peakgear.co.uk', site: 'peakgear.co.uk', current: 'trailhead-outfitters.com', read: [], offers: siteOffers('move'), ...o });

/** Mounts the Assistant's run view with the card slot, and raises `ask` the way the main process does. */
async function raise(ask: PausedAsk): Promise<HTMLElement> {
  useFakeTimers();
  installFakeBridge();
  const bridge = (dom.window as unknown as { phonuxApp: Record<string, unknown> }).phonuxApp;
  bridge.act = {
    onPause: (callback: typeof show) => {
      show = callback;
      return () => {};
    },
    answerPause: (id: string, answer: string) => {
      answered.push([id, answer]);
      return Promise.resolve(true);
    },
  };
  const root = await mount(React.createElement(PausedOr, null, React.createElement('i', { 'data-working': '' })));
  assert.ok(show, 'control: the view listens for asks');
  await act(async () => show!({ ...ask, id: 'ask-1' } as PausedAsk & { id: string }));
  return root;
}
const text = (root: HTMLElement, sel: string): string | null => root.querySelector(sel)?.textContent ?? null;
const labels = (root: HTMLElement): string[] => [...root.querySelectorAll('[data-assistant-pause-answers] button:not([data-assistant-pause-stop])')].map((b) => b.textContent ?? '');
const button = (root: HTMLElement, sel: string): HTMLButtonElement => root.querySelector<HTMLButtonElement>(sel)!;
const pointer = (type: string): Event => new dom.window.MouseEvent(type, { bubbles: true, cancelable: true });
async function hold(el: Element, ms: number): Promise<void> {
  await act(async () => void el.dispatchEvent(pointer('pointerdown')));
  await advance(ms);
}

test('each card says what the plan says, in the app\'s words, with the answers that kind of stop offers', async () => {
  const cases: { ask: PausedAsk; title: string; body: string; answers: string[] }[] = [
    { ask: site(), title: 'Next stop, www.peakgear.co.uk', body: 'I stopped before leaving trailhead-outfitters.com. A page can ask me to go places you did not mean, so I check with you first.', answers: ['Go to www.peakgear.co.uk', "I'll finish it myself"] },
    { ask: site({ kind: 'redirect', offers: siteOffers('redirect') }), title: 'Next stop, www.peakgear.co.uk', body: 'I stopped. trailhead-outfitters.com sent me on to another site, and it is not a site you named for this task.', answers: ['Go to www.peakgear.co.uk', "I'll finish it myself"] },
    { ask: site({ kind: 'return', host: 'shop.example', site: 'shop.example', url: 'https://shop.example/', read: ['a.example', 'b.example'], hold: true, offers: siteOffers('return') }), title: 'Next stop, shop.example', body: 'I stopped before going back. This task has read a.example, b.example since it left shop.example.', answers: ['Hold to go to shop.example', "I'll finish it myself"] },
    { ask: site({ kind: 'typing', host: 'ads.example', site: 'ads.example', url: 'https://ads.example/', offers: siteOffers('typing') }), title: 'Typing into ads.example', body: 'I stopped. The box is part of ads.example, inside this page, so what I type would go to ads.example.', answers: ['Type it', "I'll finish it myself"] },
    { ask: site({ kind: 'itself', host: 'evil.example', site: 'evil.example', url: 'https://evil.example/', offers: siteOffers('itself') }), title: 'The page went to evil.example by itself', body: 'I have not read it yet.', answers: ['Read it', 'Go back'] },
    { ask: postAsk('forum.example'), title: 'I stopped before posting', body: 'The next step sends what I typed to forum.example, where others may see it.', answers: ['Let it post', "I'll finish it myself"] },
  ];
  for (const c of cases) {
    const root = await raise(c.ask);
    assert.equal(text(root, '[data-assistant-pause-title]'), c.title);
    assert.equal(text(root, '[data-assistant-pause-body]'), c.body);
    assert.deepEqual(labels(root), c.answers);
    assert.equal(text(root, '[data-assistant-pause-stop]'), 'Stop the adventure');
    assert.equal(root.querySelector('[data-working]'), null, 'the card stands in place of the working line');
    await cleanup();
    resetPayPauseForTests();
  }
});

test('the address is whole, with only the registrable name in bold, the part from the question mark on its own line, and no user name', async () => {
  const root = await raise(site({ url: 'https://name:secret@www.peakgear.co.uk:8443/boots/ridgeline-2?size=44&ref=t' }));
  const address = root.querySelector('[data-assistant-pause-address]')!;
  assert.equal(address.querySelector('[data-assistant-pause-site]')?.textContent, 'peakgear.co.uk');
  assert.equal(address.querySelectorAll('b').length, 1, 'only one part is bold');
  assert.equal(address.firstChild?.textContent, 'https://www.', 'the host\'s own prefix is plain');
  assert.equal(address.querySelector('div')?.textContent, '?size=44&ref=t', 'the part from ? on has its own line');
  assert.ok(address.textContent?.startsWith('https://www.peakgear.co.uk:8443/boots/ridgeline-2'), 'the whole address, port and path included');
  assert.doesNotMatch(root.textContent ?? '', /name|secret/, 'a user name or password in an address is never shown');
});

test('a long address says so, and a lookalike host is bold whole when it does not end in the site\'s name', async () => {
  const long = await raise(site({ url: `https://www.peakgear.co.uk/${'x'.repeat(160)}` }));
  assert.deepEqual([...long.querySelectorAll('[data-assistant-pause-line]')].map((l) => l.textContent), ['This address is long.']);
  await cleanup();
  resetPayPauseForTests();
  const odd = await raise(site({ site: 'elsewhere.example' }));
  assert.equal(odd.querySelector('[data-assistant-pause-site]')?.textContent, 'www.peakgear.co.uk');
});

test('the lines say whether the person is signed in there and what the task has read', async () => {
  const signedIn = await raise(site({ signedIn: true, read: ['trailhead-outfitters.com'] }));
  const lines = [...signedIn.querySelectorAll('[data-assistant-pause-line]')];
  assert.deepEqual(lines.map((l) => l.textContent), ['You are signed in there. I will see what you see.', 'This task has read trailhead-outfitters.com. What it read could go with me.']);
  await cleanup();
  resetPayPauseForTests();
  const out = await raise(site({ read: ['trailhead-outfitters.com'], offers: siteOffers('move', true, true) }));
  assert.deepEqual([...out.querySelectorAll('[data-assistant-pause-line]')].map((l) => l.textContent), ['You are not signed in there.', 'This task has read trailhead-outfitters.com. What it read could go with me.']);
  assert.deepEqual(labels(out), ['Go there signed out', 'Hold to use my logins there', "I'll finish it myself"]);
});

test('a plain press answers a low-risk question only after the card has been on screen for its moment', async () => {
  const root = await raise(site());
  const yes = button(root, '[data-assistant-pause-allow]');
  assert.equal(yes.disabled, true, 'not yet');
  await advance(ARM_MS - 1);
  assert.equal(yes.disabled, true, 'not one tick early');
  await click(yes);
  assert.deepEqual(answered, [], 'a press before its moment answers nothing');
  await advance(1);
  assert.equal(yes.disabled, false);
  await click(yes);
  assert.deepEqual(answered, [['ask-1', 'continue']], 'one press says yes, and no hold was needed');
});

test('no, stop and finishing it themselves answer at once, even before the yes is ready', async () => {
  const root = await raise(site());
  await click(button(root, '[data-assistant-pause-mine="mine"]'));
  assert.deepEqual(answered, [['ask-1', 'mine']]);
  await cleanup();
  resetPayPauseForTests();
  answered.length = 0;
  const again = await raise(site());
  await click(again.querySelector('[data-assistant-pause-stop]')!);
  assert.deepEqual(answered, [['ask-1', 'stop']]);
});

test('use my logins, and going back after reading a page where the person is signed in, answer only after a hold, never on a click', async () => {
  const cases: { ask: SiteAsk; answer: PauseAnswer; sel: string }[] = [
    { ask: site({ offers: siteOffers('move', true, true) }), answer: 'logins', sel: '[data-assistant-pause-mine="logins"]' },
    { ask: site({ kind: 'return', hold: true, offers: siteOffers('return') }), answer: 'continue', sel: '[data-assistant-pause-allow]' },
    { ask: site({ hold: true }), answer: 'continue', sel: '[data-assistant-pause-allow]' },
  ];
  for (const c of cases) {
    const root = await raise(c.ask);
    await advance(ARM_MS);
    const el = button(root, c.sel);
    assert.equal(el.hasAttribute('data-hold'), true, `${c.answer} is a hold`);
    await click(el);
    await advance(HOLD_MS + 50);
    assert.deepEqual(answered, [], 'a click, from a mouse or a script, answers nothing');
    await hold(el, HOLD_MS - 1);
    await act(async () => void el.dispatchEvent(pointer('pointerup')));
    await advance(HOLD_MS);
    assert.deepEqual(answered, [], 'letting go early answers nothing');
    await hold(el, HOLD_MS);
    assert.deepEqual(answered, [['ask-1', c.answer]], 'held for the whole time, it answers once');
    answered.length = 0;
    await cleanup();
    resetPayPauseForTests();
  }
});

test('the hold cannot start before the card is ready, and a press on the keyboard holds the same way', async () => {
  const root = await raise(site({ offers: siteOffers('move', true, true) }));
  const logins = button(root, '[data-assistant-pause-mine="logins"]');
  await hold(logins, HOLD_MS + 10);
  assert.deepEqual(answered, [], 'a hold begun before the card was ready answers nothing');
  await act(async () => void logins.dispatchEvent(pointer('pointerup')));
  await advance(ARM_MS);
  await act(async () => void logins.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })));
  await advance(HOLD_MS - 1);
  assert.deepEqual(answered, []);
  await advance(1);
  assert.deepEqual(answered, [['ask-1', 'logins']]);
});

test('the chips show the page this task starts on without a cross, and each site the task names with one', async () => {
  guests.set('p1', { id: 5, url: 'https://www.trailhead-outfitters.com/boots' });
  setDraftForTests('a1', 'Compare the boots with summitsupply.com');
  const changes: string[][] = [];
  const root = await mount(React.createElement(NamedSitesBox, { assistantId: 'a1', page: 'p1', removed: [], onChange: (next: string[]) => changes.push(next) }));
  const chips = [...root.querySelectorAll('[data-named-site]')];
  assert.deepEqual(chips.map((c) => c.getAttribute('data-named-site')), ['trailhead-outfitters.com', 'summitsupply.com']);
  assert.deepEqual(chips.map((c) => c.textContent), ['Ttrailhead-outfitters.com', 'Ssummitsupply.com'], 'a letter mark, never a picture');
  assert.equal(root.querySelectorAll('img').length, 0, 'nothing is fetched for a site');
  assert.equal(chips[0]!.querySelector('.MuiChip-deleteIcon'), null, 'the page it starts on has no cross');
  const cross = chips[1]!.querySelector('.MuiChip-deleteIcon')!;
  assert.ok(cross, 'a named site has one');
  assert.equal(root.querySelector('[data-named-sites-note]')?.textContent, 'The first is this page. The second is named in your task. Remove one to have me ask before I go there.');
  await click(cross);
  assert.deepEqual(changes, [['summitsupply.com']], 'the cross takes that one site off');
});

test('the note under the chips counts the page and the named sites, with only periods and commas', () => {
  assert.equal(noteOf(true, 2), 'The first is this page. The rest are named in your task. Remove one to have me ask before I go there.');
  assert.equal(noteOf(false, 1), 'It is named in your task. Remove one to have me ask before I go there.');
  assert.equal(noteOf(false, 3), 'They are named in your task. Remove one to have me ask before I go there.');
  for (const note of [noteOf(true, 1), noteOf(true, 2), noteOf(false, 1), noteOf(false, 2)]) assert.doesNotMatch(note, /[?!:;]/);
});
