/** The words of the site card and its notices, and which answers each card offers. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isPauseNotice } from '../act/pay-step.js';
import { isPostAsk, isSiteAsk } from '../act/pause-ask.js';
import { isSiteNotice, needsHold, showAddress, siteOffers, SITE_NOTICES, wordPostAsk, wordSiteAsk, type SiteAsk } from '../act/site-step.js';

const ask = (over: Partial<SiteAsk> = {}): SiteAsk => ({ ask: 'site', kind: 'move', url: 'https://mail.example.com/inbox', host: 'mail.example.com', site: 'example.com', current: 'shop.example', read: [], offers: siteOffers('move'), ...over });

test('each card says what the plan says, with the host and the sites named', () => {
  assert.deepEqual(wordSiteAsk(ask()), {
    title: 'Next stop, mail.example.com',
    body: 'I stopped before leaving shop.example. A page can ask me to go places you did not mean, so I check with you first.',
    lines: [],
    answers: [
      { answer: 'continue', label: 'Go to mail.example.com' },
      { answer: 'mine', label: "I'll finish it myself" },
      { answer: 'stop', label: 'Stop the adventure' },
    ],
  });
  const back = wordSiteAsk(ask({ kind: 'return', host: 'shop.example', site: 'shop.example', read: ['example.com', 'other.example'], offers: siteOffers('return') }));
  assert.equal(back.body, 'I stopped before going back. This task has read example.com, other.example since it left shop.example.');
  const typing = wordSiteAsk(ask({ kind: 'typing', host: 'ads.example', site: 'ads.example', offers: siteOffers('typing') }));
  assert.equal(typing.title, 'Typing into ads.example');
  assert.equal(typing.body, 'I stopped. The box is part of ads.example, inside this page, so what I type would go to ads.example.');
  assert.equal(typing.answers[0]!.label, 'Type it');
  const itself = wordSiteAsk(ask({ kind: 'itself', host: 'evil.example', offers: siteOffers('itself') }));
  assert.deepEqual([itself.title, itself.body, itself.answers.map((a) => a.label)], ['The page went to evil.example by itself', 'I have not read it yet.', ['Read it', 'Go back', 'Stop the adventure']]);
});

test('the lines under the address say when the person is signed in and what has been read', () => {
  assert.deepEqual(wordSiteAsk(ask({ signedIn: true, read: ['shop.example'] })).lines, ['You are signed in there. I will see what you see.', 'This task has read shop.example. What it read could go with me.']);
  assert.deepEqual(wordSiteAsk(ask({ signedIn: false })).lines, []);
  assert.deepEqual(wordSiteAsk(ask({ url: `https://a.example/${'x'.repeat(200)}` })).lines, ['This address is long.']);
});

test('all the card copy and notices use only periods and commas', () => {
  const texts: string[] = [];
  for (const kind of ['move', 'return', 'typing', 'itself'] as const) {
    const w = wordSiteAsk(ask({ kind, signedIn: true, read: ['a.example'], offers: siteOffers(kind) }));
    texts.push(w.title, w.body, ...w.lines, ...w.answers.map((a) => a.label));
  }
  const post = wordPostAsk({ ask: 'post', host: 'a.example', offers: ['continue', 'mine', 'stop'] });
  texts.push(post.title, post.body, ...post.answers.map((a) => a.label), SITE_NOTICES.declined('a.example'), SITE_NOTICES.itself('a.example'), SITE_NOTICES.tooMany);
  for (const t of texts) assert.equal(/[?!:;—–]/.test(t), false, t);
});

test('the address is shown without a user name, long ones say so, and the part from the question mark is apart', () => {
  assert.equal(showAddress('https://bank.example@evil.example/x?d=1').head, 'https://evil.example/x');
  assert.equal(showAddress('https://u:p@evil.example/x?d=1#f').query, '?d=1#f');
  assert.equal(showAddress('https://a.example/x').long, false);
  assert.equal(showAddress(`https://a.example/?${'q'.repeat(150)}`).long, true);
});

test('only the offered answers are on a card, and a refused landing cannot be read', () => {
  assert.deepEqual(siteOffers('move'), ['continue', 'mine', 'stop']);
  assert.deepEqual(siteOffers('itself'), ['read', 'back', 'stop']);
  assert.deepEqual(siteOffers('itself', false), ['back', 'stop']);
  assert.equal(wordSiteAsk(ask({ kind: 'itself', offers: siteOffers('itself', false) })).answers.some((a) => a.answer === 'read'), false);
});

test('the notices are pause notices, so the panel shows them as they are', () => {
  for (const n of [SITE_NOTICES.declined('a.example'), SITE_NOTICES.itself('a.example'), SITE_NOTICES.tooMany]) {
    assert.equal(isSiteNotice(n), true, n);
    assert.equal(isPauseNotice(n), true, n);
  }
  assert.equal(isSiteNotice('Stopped before opening a.example. I did not open it. Also this.'), false);
  assert.equal(isPauseNotice('Stopped'), false);
});

test('the guards tell the three asks apart', () => {
  assert.equal(isSiteAsk(ask()), true);
  assert.equal(isPostAsk(ask()), false);
  assert.equal(isPostAsk({ ask: 'post', host: 'a.example', offers: [] }), true);
  assert.equal(isSiteAsk({ kind: 'pay', control: '', host: 'a', by: 'name' }), false);
});

test('the redirect card says the page sent the run on, and the card for a risky yes names the logins in the app\'s words', () => {
  const redirect = wordSiteAsk(ask({ kind: 'redirect', host: 'evil.example', current: 'shop.example', offers: siteOffers('redirect') }));
  assert.equal(redirect.title, 'Next stop, evil.example');
  assert.equal(redirect.body, 'I stopped. shop.example sent me on to another site, and it is not a site you named for this task.');
  assert.deepEqual(redirect.answers.map((a) => a.answer), ['continue', 'mine', 'stop']);
  assert.equal(SITE_NOTICES.redirected('evil.example'), 'Stopped. The page tried to go to evil.example, and I did not open it.');
  assert.equal(isSiteNotice(SITE_NOTICES.redirected('evil.example')), true);

  const signedOut = wordSiteAsk(ask({ offers: siteOffers('move', true, true) }));
  assert.deepEqual(signedOut.answers.map((a) => a.label), ['Go there signed out', 'Use my logins there', "I'll finish it myself", 'Stop the adventure']);
  assert.deepEqual(siteOffers('itself', true, true), ['read', 'back', 'stop'], 'a page already loaded has no logins to choose');
});

test('only the risky yes is held: the card says which, and the logins are always held', () => {
  assert.equal(needsHold({ hold: true }, 'continue'), true);
  assert.equal(needsHold({ hold: true }, 'read'), true);
  assert.equal(needsHold({}, 'continue'), false, 'control: a low-risk yes is a press');
  assert.equal(needsHold({}, 'logins'), true);
  for (const answer of ['mine', 'stop', 'back'] as const) assert.equal(needsHold({ hold: true }, answer), false, `${answer} never waits`);
});

test('every word on the cards uses only periods and commas', () => {
  const kinds = ['move', 'return', 'typing', 'itself', 'redirect'] as const;
  const words = kinds.flatMap((kind) => {
    const w = wordSiteAsk(ask({ kind, signedIn: true, read: ['a.example'], offers: siteOffers(kind, true, true) }));
    return [w.title, w.body, ...w.lines, ...w.answers.map((a) => a.label)];
  });
  for (const text of [...words, SITE_NOTICES.redirected('b.example'), SITE_NOTICES.itself('b.example'), SITE_NOTICES.declined('b.example')]) assert.doesNotMatch(text.replace(/b\.example|a\.example/g, ''), /[?!:;]/, text);
});
