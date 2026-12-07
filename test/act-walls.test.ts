/**
 * The wall detector's own mechanical gate — same shape as test/act-apply.test.ts:
 * no model, no Electron, no network. Pure functions and fixture
 * SimpleDocuments/HTML strings only, so this exercises exactly the code path
 * main/electron/actuate.ts calls (detectLoginWall, isLoginWallCleared,
 * interpretChallengeMarker) without needing the 'electron' module that only
 * resolves under the real runtime — see test/act-service.test.ts's own note
 * on why it avoids importing actuate.ts directly.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { CHALLENGE_MARKER_SCRIPT, interpretChallengeMarker } from '../act/challenge-marker.js';
import {
  detectLoginWall,
  isLoginWallCleared,
  type LoginWallCheckInput,
} from '../act/walls.js';
import { emptyDocument } from './hostFixture.js';
import type { SimpleDocument } from '../host-types.js';

function docWithCallout(url: string, text: string): SimpleDocument {
  const doc = emptyDocument(url);
  doc.blocks.push({ type: 'callout', variant: 'warning', inlines: [{ type: 'text', text }] });
  return doc;
}

function baseInput(overrides: Partial<LoginWallCheckInput>): LoginWallCheckInput {
  return {
    doc: emptyDocument('https://example.com/'),
    html: '',
    landedUrl: 'https://example.com/',
    ...overrides,
  };
}

test('a 403 Forbidden hard-block callout is detected as a login wall', () => {
  const doc = docWithCallout('https://stackoverflow.com/', '403 Forbidden');
  const result = detectLoginWall(baseInput({ doc, landedUrl: 'https://stackoverflow.com/' }));
  assert.ok(result);
  assert.equal(result?.kind, 'login');
  assert.match(result?.reason ?? '', /hard block/);
});

test('a 401 Unauthorized hard-block callout is detected as a login wall', () => {
  const doc = docWithCallout('https://example.com/private', '401 Unauthorized');
  const result = detectLoginWall(baseInput({ doc, landedUrl: 'https://example.com/private' }));
  assert.ok(result);
  assert.equal(result?.kind, 'login');
});

test('an unrelated fetch failure (not a 401/403 shape) is NOT treated as a wall', () => {
  const doc = docWithCallout('https://example.com/', 'fetch failed: getaddrinfo ENOTFOUND example.com');
  const result = detectLoginWall(baseInput({ doc }));
  assert.equal(result, null);
});

test('a password field inside a <form> in the raw HTML is detected as a login wall', () => {
  const html = `<html><body><form action="/login" method="post">
    <label>Email <input type="email" name="email"></label>
    <label>Password <input type="password" name="password"></label>
    <button type="submit">Sign in</button>
  </form></body></html>`;
  const result = detectLoginWall(baseInput({ html, landedUrl: 'https://old.reddit.com/login' }));
  assert.ok(result);
  assert.equal(result?.kind, 'login');
  assert.match(result?.reason ?? '', /password field/);
});

test('a password field OUTSIDE any <form> does not fire the login-form signal', () => {
  const html = `<html><body><div><input type="password" name="password"></div></body></html>`;
  const result = detectLoginWall(baseInput({ html }));
  assert.equal(result, null);
});

test('a thin page with sign-in text and no signed-in marker is a login wall', () => {
  const doc = emptyDocument('https://example.com/r/programming/');
  doc.blocks.push({ type: 'paragraph', inlines: [{ type: 'text', text: 'Please sign in to continue.' }] });
  const result = detectLoginWall(baseInput({ doc, landedUrl: 'https://example.com/r/programming/' }));
  assert.ok(result);
  assert.equal(result?.kind, 'login');
  assert.match(result?.reason ?? '', /thin page/);
});

test('the SAME thin page does NOT fire once the account marker says signed in', () => {
  const doc = emptyDocument('https://example.com/r/programming/');
  doc.blocks.push({ type: 'paragraph', inlines: [{ type: 'text', text: 'Please sign in to continue.' }] });
  doc.account = { items: [{ label: 'Log out', href: '/logout' }], signedIn: true };
  const result = detectLoginWall(baseInput({ doc, landedUrl: 'https://example.com/r/programming/' }));
  assert.equal(result, null);
});

test('a landed URL path matching /login/ is detected even with no other signal', () => {
  const result = detectLoginWall(
    baseInput({ landedUrl: 'https://old.reddit.com/login?dest=%2Fr%2Fprogramming%2F' }),
  );
  assert.ok(result);
  assert.equal(result?.kind, 'login');
  assert.match(result?.reason ?? '', /login route/);
});

test('/signin/ and /auth/ paths are also detected', () => {
  assert.ok(detectLoginWall(baseInput({ landedUrl: 'https://example.com/signin' })));
  assert.ok(detectLoginWall(baseInput({ landedUrl: 'https://example.com/auth/' })));
});

test('a normal, real-content page with no wall signal is not flagged', () => {
  const doc = emptyDocument('https://en.wikipedia.org/wiki/Example');
  for (let i = 0; i < 5; i++) {
    doc.blocks.push({
      type: 'paragraph',
      inlines: [{ type: 'text', text: 'A long, ordinary paragraph of real article content. '.repeat(5) }],
    });
  }
  const result = detectLoginWall(baseInput({ doc, landedUrl: 'https://en.wikipedia.org/wiki/Example' }));
  assert.equal(result, null);
});

test('isLoginWallCleared is true only once the password field is gone AND the account marker is signed in', () => {
  const passwordHtml = '<form><input type="password"></form>';
  const clearHtml = '<div>no form here</div>';
  const signedInDoc = emptyDocument('https://example.com/');
  signedInDoc.account = { items: [{ label: 'Log out', href: '/logout' }], signedIn: true };
  const signedOutDoc = emptyDocument('https://example.com/');

  assert.equal(isLoginWallCleared(passwordHtml, signedInDoc), false, 'password field still present');
  assert.equal(isLoginWallCleared(clearHtml, signedOutDoc), false, 'no signed-in marker yet');
  assert.equal(isLoginWallCleared(clearHtml, signedInDoc), true, 'both conditions met');
});

test('interpretChallengeMarker reports a wall when the script found a known vendor', () => {
  const result = interpretChallengeMarker(JSON.stringify({ present: true, reason: 'reCAPTCHA widget present' }));
  assert.ok(result);
  assert.equal(result?.kind, 'challenge');
  assert.equal(result?.reason, 'reCAPTCHA widget present');
});

test('interpretChallengeMarker reports no wall when present is false', () => {
  assert.equal(interpretChallengeMarker(JSON.stringify({ present: false, reason: '' })), null);
});

test('interpretChallengeMarker fails open (no wall) on malformed script output', () => {
  assert.equal(interpretChallengeMarker('not json'), null);
  assert.equal(interpretChallengeMarker('{}'), null);
});

test('CHALLENGE_MARKER_SCRIPT never calls a submit-shaped method or assigns into anything it finds — it only reads', () => {
  // The mechanical half of this entry's evidence bullet: grep the script's
  // OWN source (not just the surrounding files) for anything that could
  // submit a challenge widget's response rather than merely detect it.
  assert.doesNotMatch(CHALLENGE_MARKER_SCRIPT, /\.click\s*\(/);
  assert.doesNotMatch(CHALLENGE_MARKER_SCRIPT, /\.submit\s*\(/);
  assert.doesNotMatch(CHALLENGE_MARKER_SCRIPT, /dispatchEvent/);
  assert.doesNotMatch(CHALLENGE_MARKER_SCRIPT, /\.value\s*=/);
  assert.doesNotMatch(CHALLENGE_MARKER_SCRIPT, /grecaptcha|hcaptcha\.execute|turnstile\.(reset|render)/i);
});

/**
 * The marker script run in jsdom: real selector matching, attributes, labels and inline styles, so a selector the
 * script mistypes matches nothing here too. jsdom lays nothing out, so each element's box comes from its own
 * `width`/`height` attributes or inline `width`/`height`/`left`/`top` (default: 80px from the top left, a native
 * checkbox 13x13, an iframe 300x150, an empty element 0 high, a text one 20 high and 8px a character wide). An
 * element inside `display:none` or `[hidden]` has no box. The window is 1280x800 unless `view` says otherwise.
 */
function markerPage(html: string, view: { width?: number; height?: number } = {}) {
  const dom = new JSDOM(html.startsWith('<!doctype') ? html : `<!doctype html><html><head></head><body>${html}</body></html>`, { runScripts: 'outside-only' });
  const { window } = dom;
  const px = (v: string | null | undefined): number | undefined => {
    const m = /^\s*(-?\d+(?:\.\d+)?)(?:px)?\s*$/.exec(v ?? '');
    return m ? Number(m[1]) : undefined;
  };
  window.Element.prototype.getBoundingClientRect = function (this: Element) {
    const el = this as HTMLElement;
    let gone = false;
    for (let n: HTMLElement | null = el; n; n = n.parentElement) if (n.hidden || n.style?.display === 'none') gone = true;
    const text = (el.textContent ?? '').trim();
    const isBox = el.tagName === 'INPUT' && ['checkbox', 'radio'].includes((el as HTMLInputElement).type);
    const w = gone ? 0 : px(el.getAttribute('width')) ?? px(el.style?.width) ?? (isBox ? 13 : el.tagName === 'IFRAME' ? 300 : 8 * text.length);
    const h = gone ? 0 : px(el.getAttribute('height')) ?? px(el.style?.height) ?? (isBox ? 13 : el.tagName === 'IFRAME' ? 150 : text ? 20 : 0);
    const x = px(el.style?.left) ?? 80;
    const y = px(el.style?.top) ?? 80;
    return { width: w, height: h, left: x, top: y, right: x + w, bottom: y + h, x, y, toJSON() {} } as DOMRect;
  };
  // innerText is not implemented by jsdom.
  Object.defineProperty(window.HTMLElement.prototype, 'innerText', { get() { return this.textContent; } });
  Object.defineProperty(window, 'innerWidth', { value: view.width ?? 1280, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: view.height ?? 800, configurable: true });
  const json = window.eval(CHALLENGE_MARKER_SCRIPT) as string;
  assert.equal(typeof json, 'string', 'the marker script ran and returned its JSON');
  return interpretChallengeMarker(json);
}

const isWall = (html: string, view?: { width?: number; height?: number }) => markerPage(html, view)?.kind === 'challenge';
const page = (title: string, body: string) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;
const FILLER = 'The committee met on Tuesday to discuss the budget for the coming year, and members raised questions about road repairs, library hours and the new park. '.repeat(25);

test('the marker script source has no control characters (a single backslash in the template literal would make one)', () => {
  assert.doesNotMatch(CHALLENGE_MARKER_SCRIPT, /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/);
  assert.match(CHALLENGE_MARKER_SCRIPT, /\\\.\\\.\\\./, 'the title regex escapes its dots');
});

test('CHALLENGE_MARKER_SCRIPT reports a DataDome frame, which leaves the page itself blank and titled with its bare domain', () => {
  const r = markerPage(page('example.com', '<iframe src="https://geo.captcha-delivery.com/captcha/?k=1" width="390" height="600"></iframe>'));
  assert.deepEqual(r, { kind: 'challenge', reason: 'DataDome widget present' });
});

test('a reCAPTCHA frame kept at display:none (ft.com, on every page) is not a challenge: nothing stops the person', () => {
  assert.equal(markerPage('<iframe src="https://www.google.com/recaptcha/api2/anchor?k=1" style="display:none"></iframe>'), null);
  assert.deepEqual(markerPage('<iframe src="https://www.google.com/recaptcha/api2/anchor?k=1" width="304" height="78"></iframe>'), { kind: 'challenge', reason: 'reCAPTCHA widget present' });
});

test("invisible reCAPTCHA's corner badge is not a challenge (hbr.org, issuu.com), but the puzzle frame it opens is", () => {
  const badge = 'https://www.google.com/recaptcha/enterprise/anchor?ar=1&amp;k=key&amp;co=x&amp;hl=en&amp;v=y&amp;size=invisible&amp;cb=z';
  assert.equal(markerPage(`<iframe src="${badge}" width="256" height="60"></iframe>`), null);
  const puzzle = 'https://www.google.com/recaptcha/api2/bframe?hl=en&amp;v=y&amp;k=key';
  assert.deepEqual(markerPage(`<iframe src="${puzzle}" width="400" height="580"></iframe>`), { kind: 'challenge', reason: 'reCAPTCHA widget present' });
});

test("AWS WAF's puzzle script counts without a box to draw", () => {
  assert.deepEqual(markerPage('<script src="https://x.captcha.awswaf.com/x/jsapi.js"></script>'), { kind: 'challenge', reason: 'AWS WAF CAPTCHA widget present' });
});

// Ported from the review's probe fixtures, each as the live page stood once its scripts ran: none of these is a wall.
const NOT_WALLS: [string, string][] = [
  ['fp-login-hcaptcha-invisible', page('Log in &middot; Example', '<form style="margin:80px" action="/x" method="post"><h1>Log in</h1><p><input name="email" placeholder="Email"></p><p><input type="password" name="pw" placeholder="Password"></p><div class="h-captcha" data-sitekey="10000000-ffff-ffff-ffff-000000000001" data-size="invisible"><iframe src="https://newassets.hcaptcha.com/captcha/v1/b1c/static/hcaptcha.html#frame=checkbox-invisible" style="display:none"></iframe></div><button>Log in</button></form><div><iframe src="https://newassets.hcaptcha.com/captcha/v1/b1c/static/hcaptcha.html#frame=challenge&amp;id=0sjx" title="hCaptcha challenge" width="300" height="150" style="visibility:hidden"></iframe></div>')],
  ['fp-login-recaptcha-v2-invisible', page('Sign in &middot; Example', '<form style="margin:80px" action="/x" method="post"><h1>Sign in</h1><p><input name="email" placeholder="Email"></p><p><input type="password" name="pw" placeholder="Password"></p><button class="g-recaptcha" data-sitekey="6LeIxAcTAAAAAJcZVRqyHh71UMIEGNQ_MXjiZKhI" data-size="invisible" data-callback="onSubmit">Sign in</button></form><div class="grecaptcha-badge"><iframe src="https://www.google.com/recaptcha/api2/anchor?ar=1&amp;k=6LeI&amp;size=invisible" title="reCAPTCHA" name="a-7fmgexpdmy6b" width="256" height="60"></iframe></div><div><iframe src="https://www.google.com/recaptcha/api2/bframe?hl=en&amp;k=6LeI" title="recaptcha challenge expires in two minutes" name="c-7fmgexpdmy6b" width="1278" height="150" style="visibility:hidden"></iframe></div>')],
  ['fp-login-tiny-captcha-iframe', page('Log in &middot; Example', '<form style="margin:80px" action="/x" method="post"><h1>Log in</h1><p><input name="email" placeholder="Email"></p><p><input type="password" name="pw" placeholder="Password"></p><button>Log in</button><iframe src="/captcha-frame.html?mode=invisible-preload" title="captcha" width="1" height="1" style="position:absolute;left:-9999px;top:0;border:0;opacity:0" tabindex="-1" aria-hidden="true"></iframe></form>')],
  ['fp-login-turnstile-invisible', page('Log in &middot; Example', '<form style="margin:80px" action="/x" method="post"><h1>Log in</h1><p><input name="email" placeholder="Email"></p><p><input type="password" name="pw" placeholder="Password"></p><div class="cf-turnstile" data-sitekey="1x00000000000000000000BB"></div><button>Log in</button></form>')],
  ['fp-login-zero-captcha-iframe', page('Log in &middot; Example', '<form style="margin:80px" action="/x" method="post"><h1>Log in</h1><p><input name="email" placeholder="Email"></p><p><input type="password" name="pw" placeholder="Password"></p><button>Log in</button><iframe src="/captcha-frame.html?mode=invisible-preload" title="captcha" width="0" height="0" style="border:0" tabindex="-1" aria-hidden="true"></iframe></form>')],
  ['fp-long-blog-i-am-human', page("On making mistakes | Sam's notebook", `<header><a href="/">Sam's notebook</a></header><article><h1>On making mistakes</h1><p>${FILLER}</p><p>Some days I forget to eat lunch. Today I remembered. The coffee was cold, the train was late, and the dog chewed my left shoe. I am human, after all, and these things happen. Tomorrow will be better.</p><p>${FILLER}</p></article>`)],
  ['fp-short-blog-i-am-human', page("A Tuesday | Sam's notebook", '<header><a href="/">Sam\'s notebook</a> &middot; <a href="/about">About</a> &middot; <a href="/archive">Archive</a></header><article><h1>A Tuesday</h1><p><time>October 28, 2026</time></p><p>Some days I forget to eat lunch. Today I remembered. The coffee was cold, the train was late, and the dog chewed my left shoe. I am human, after all, and these things happen. Tomorrow will be better.</p><p>See you next week.</p></article><footer>&copy; 2026 Sam</footer>')],
  ['fp-yt-embed-captcha', page('Why do websites keep asking me to click on traffic lights?', `<article><h1>Why do websites keep asking me to click on traffic lights?</h1><p>CAPTCHAs are the little puzzles that sites use to tell people and bots apart. ${FILLER}</p><iframe width="560" height="315" src="https://www.youtube.com/embed/WqSQCfVPnN8" title="Why CAPTCHAs Are Getting Harder" frameborder="0" allowfullscreen></iframe><p>${FILLER}</p></article>`)],
  ['fp-yt-embed-challenge', page('Our team did the ice bucket thing', `<article><h1>Our team did the ice bucket thing</h1><p>${FILLER}</p><iframe width="560" height="315" src="https://www.youtube.com/embed/XS6ysDFTbLU" title="ALS Ice Bucket Challenge - Office Edition" frameborder="0" allowfullscreen></iframe></article>`)],
  ['fp-yt-embed-human', page('Weekend playlist: five songs for a rainy Sunday', `<article><h1>Weekend playlist: five songs for a rainy Sunday</h1><p>${FILLER}</p><iframe width="560" height="315" src="https://www.youtube.com/embed/L3wKzyIN1yk" title="Rag&#39;n&#39;Bone Man - Human (Official Video)" frameborder="0" allowfullscreen></iframe><p>${FILLER}</p></article>`)],
  // The review's real pages, reduced to what tripped the old rules.
  ['Wikipedia I_Am_Not_a_Robot (link titles)', page('I Am Not a Robot - Wikipedia', `<p>${FILLER}</p><a href="/wiki/I_Am_Not_a_Robot" title="I Am Not a Robot">I Am Not a Robot</a> <a href="/wiki/I%27m_Not_a_Robot_(film)" title="I'm Not a Robot (film)">I'm Not a Robot</a>`)],
  ['Wikipedia Marina_Diamandis (link with role=button)', page('Marina Diamandis - Wikipedia', `<p>${FILLER}</p><a role="button" href="/wiki/I_Am_Not_a_Robot" aria-label="I Am Not a Robot">I Am Not a Robot</a>`)],
  ['Wikipedia Are_You_Human%3F (title)', page('Are You Human? - Wikipedia', `<p>${FILLER}</p>`)],
  ['YouTube results for "marina i am not a robot"', page('marina i am not a robot - YouTube', `<p>${FILLER}</p><button aria-label="I Am Not a Robot || Marina and the Diamonds" style="width:300px;height:60px">Play</button>`)],
  ['a page titled "Security Checkup"', page('Security Checkup', '<p>Review your account settings.</p>')],
  ['a page titled "One more step to finish creating your account"', page('One more step to finish creating your account', '<p>Choose a username.</p>')],
  ['a page titled "Security checkpoint wait times at SFO"', page('Security checkpoint wait times at SFO', '<p>Lines are short this morning.</p>')],
  ['a page titled "Just a moment - my blog"', page('Just a moment - my blog', `<p>${FILLER}</p>`)],
];

for (const [name, html] of NOT_WALLS) {
  test(`not a wall: ${name}`, () => {
    assert.equal(markerPage(html), null);
  });
}

// Ported from the probe's true-positive fixtures: each one is a wall.
const WALLS: [string, string, RegExp][] = [
  ['tp-frame-name-captcha', page('example.org', '<div style="margin:80px"><p>example.org</p><iframe src="about:blank" name="captcha-box" width="304" height="164"></iframe></div>'), /captcha frame is drawn/],
  ['tp-frame-src-captcha', page('example.org', '<div style="margin:80px"><p>example.org</p><iframe src="/captcha-frame.html?k=abc" width="304" height="164"></iframe></div>'), /captcha frame is drawn/],
  ['tp-i-am-human', page('example.net', '<div style="font:16px sans-serif;margin:80px"><p>example.net</p><label><input type="checkbox"> I am human</label></div>'), /control asks.*: i am human$/],
  ['tp-labelled-control', page('Welcome', `<div style="font:16px sans-serif;margin:40px"><p>${FILLER}</p><div role="checkbox" aria-label="I am human" tabindex="0" style="width:300px;height:70px;border:1px solid #888"></div></div>`), /control asks.*: i am human$/],
  ['tp-title-moment', page('Just a moment…', '<div style="font:16px sans-serif;margin:80px"><h1>www.example.com</h1><p>Verifying you are human. This may take a few seconds.</p><p>www.example.com needs to review the security of your connection before proceeding.</p><p>Ray ID: 8f2c1e2a9b7d4c11</p></div>'), /page title is a bot check: Just a moment…/],
  ['stackoverflow.com Cloudflare interstitial', page('Just a moment...', '<div><h1>stackoverflow.com</h1><p>Verifying you are human. This may take a few seconds.</p></div>'), /page title is a bot check/],
];

for (const [name, html, reason] of WALLS) {
  test(`a wall: ${name}`, () => {
    assert.match(markerPage(html)?.reason ?? '(no wall)', reason);
  });
}

test('the tp-frame-title-* fixtures are no longer walls: a frame is never judged by its title', () => {
  for (const title of ['CAPTCHA', 'Widget containing a security challenge', 'Human check']) {
    assert.equal(markerPage(page('example.org', `<div style="margin:80px"><iframe src="about:blank" title="${title}" width="304" height="84"></iframe></div>`)), null, title);
  }
});

// One test per mutant that survived the review, plus the new rules' own boundaries.

test('frame rule: src, src "challenge" and name each count on their own, case-insensitively', () => {
  assert.ok(isWall('<iframe src="/CAPTCHA/frame?k=1" width="304" height="164"></iframe>'), 'src*=captcha i');
  assert.ok(isWall('<iframe src="https://bot.example/Challenge/v2" width="304" height="164"></iframe>'), 'src*=challenge i');
  assert.ok(isWall('<iframe src="about:blank" name="CaptchaBox" width="304" height="164"></iframe>'), 'name*=captcha i');
});

test('frame rule: a frame must be at least 30x30', () => {
  assert.ok(isWall('<iframe src="/captcha?k=1" width="30" height="30"></iframe>'));
  assert.ok(!isWall('<iframe src="/captcha?k=1" width="29" height="300"></iframe>'));
  assert.ok(!isWall('<iframe src="/captcha?k=1" width="300" height="29"></iframe>'));
});

test('frame rule: a see-through, hidden or undisplayed frame is not drawn', () => {
  assert.ok(isWall('<iframe src="/captcha?k=1" width="304" height="164" style="opacity:0.06"></iframe>'));
  assert.ok(!isWall('<iframe src="/captcha?k=1" width="304" height="164" style="opacity:0.05"></iframe>'));
  assert.ok(!isWall('<iframe src="/captcha?k=1" width="304" height="164" style="visibility:hidden"></iframe>'));
  assert.ok(!isWall('<iframe src="/captcha?k=1" width="304" height="164" style="display:none"></iframe>'));
});

test('frame rule: a frame wholly outside the window is not drawn, one overlapping its edge is', () => {
  const at = (left: number, top: number) => `<iframe src="/captcha?k=1" width="300" height="160" style="position:absolute;left:${left}px;top:${top}px"></iframe>`;
  assert.ok(!isWall(at(-300, 10)), 'off the left');
  assert.ok(!isWall(at(10, -160)), 'off the top');
  assert.ok(!isWall(at(1280, 10)), 'off the right');
  assert.ok(!isWall(at(10, 800)), 'below the fold');
  assert.ok(isWall(at(-299, -159)), 'one pixel in at the top left');
  assert.ok(isWall(at(1279, 799)), 'one pixel in at the bottom right');
  assert.ok(!isWall(at(700, 10), { width: 700 }), 'the window size is read, not assumed');
});

test('frame rule: a captcha frame drawn with size=invisible is still the badge, not a check', () => {
  assert.ok(!isWall('<iframe src="/captcha/anchor?k=1&amp;size=invisible" width="304" height="164"></iframe>'));
});

test('vendor rule: a widget declared data-size=invisible (a sign-in button carrying reCAPTCHA) is not a check, a plain one is', () => {
  assert.ok(!isWall('<button class="g-recaptcha" data-size="invisible">Sign in</button>'));
  assert.ok(isWall('<div class="g-recaptcha" data-sitekey="k" style="width:304px;height:78px">x</div>'));
});

test('title rule: each bot-check title counts when it is the whole title', () => {
  for (const title of [
    'Just a moment', 'Just a moment...', 'Just a moment…', 'Checking your browser', 'Checking your browser...', 'Checking your browser…',
    'Attention Required', 'Attention Required!', 'Attention Required! | Cloudflare', 'Verify you are human', 'Verifying you are human.',
    'Verify that you are a human', 'Human Verification', 'Access Denied', 'Access to this page has been denied', 'Access to this page has been denied.',
    'Are you a robot', 'Are you a robot?', '  Just a moment...  ',
  ]) {
    assert.match(markerPage(page(title, `<p>${FILLER}</p>`))?.reason ?? '(no wall)', /page title is a bot check/, title);
  }
});

test('title rule: anchored at both ends, so a title that only starts or ends with the words is not one', () => {
  for (const title of ['Are You Human? - Wikipedia', 'Just a moment - my blog', 'Human verification at border crossings', 'Why sites say Access Denied', 'Wikipedia: Are you a robot?']) {
    assert.equal(markerPage(page(title, `<p>${FILLER}</p>`)), null, title);
  }
});

test("body rule: each of main's strong phrases counts anywhere, even deep in a long page", () => {
  for (const phrase of ['Verify you are human', 'Checking your browser', 'Are you a robot', 'Complete the check', 'Complete the security check']) {
    assert.match(markerPage(page('Welcome', `<p>${FILLER}</p><p>${phrase} before you go on.</p><p>${FILLER}</p>`))?.reason ?? '(no wall)', /body text/, phrase);
  }
});

test('body rule: "I am human" prose is not a check on a short page or a long one (the old short-page rule is gone)', () => {
  for (const phrase of ['I am human', "I'm not a robot", 'Press and hold', 'Human verification']) {
    assert.equal(markerPage(page('Notes', `<p>${phrase}</p>`)), null, phrase);
  }
});

test('control rule: each phrase counts as the whole name of a button or checkbox', () => {
  for (const phrase of ['I am human', "I'm human", 'I am not a robot', "I'm not a robot", 'I’m not a robot', 'Verify you are human', 'Press and hold', 'Press &amp; hold', '  press   AND hold  ']) {
    assert.match(markerPage(page('Welcome', `<p>${FILLER}</p><div role="button" aria-label="${phrase}" style="width:300px;height:70px"></div>`))?.reason ?? '(no wall)', /control asks/, phrase);
  }
});

test('control rule: every control shape is read, by aria-label, value, its label, or its text', () => {
  const shapes = [
    '<button style="width:200px;height:40px">I am human</button>',
    '<button aria-label="I am human" style="width:200px;height:40px"></button>',
    '<input type="button" value="I am human" style="width:200px;height:40px">',
    '<input type="submit" value="I am human" style="width:200px;height:40px">',
    '<input type="SUBMIT" value="I am human" style="width:200px;height:40px">',
    '<label><input type="checkbox"> I am human</label>',
    '<input type="checkbox" id="c"> <label for="c">I am human</label>',
    '<div role="button" style="width:200px;height:40px">Press &amp; hold</div>',
    '<div role="checkbox" aria-label="I\'m not a robot" style="width:200px;height:40px"></div>',
  ];
  for (const html of shapes) assert.ok(isWall(page('Welcome', `<p>${FILLER}</p>${html}`)), html);
});

test('control rule: a name that only contains a phrase is not one (the old 80-character rule is gone)', () => {
  for (const name of ['I am human and I like trains', 'Watch: I Am Not a Robot', 'press and hold to record']) {
    assert.equal(markerPage(page('Welcome', `<p>${FILLER}</p><button aria-label="${name}" style="width:300px;height:60px"></button>`)), null, name);
  }
});

test('control rule: never a link, nor a non-control element, whatever its name or role', () => {
  for (const html of [
    '<a href="/wiki/I_Am_Not_a_Robot" style="width:200px;height:40px">I Am Not a Robot</a>',
    '<a href="/x" role="button" style="width:200px;height:40px">I am human</a>',
    '<a href="/x" role="checkbox" aria-label="I am human" style="width:200px;height:40px"></a>',
    '<span role="link" aria-label="I am human" style="width:200px;height:40px"></span>',
    '<div title="I am human" style="width:200px;height:40px"></div>',
    '<span aria-label="I am not a robot" style="width:200px;height:40px"></span>',
    '<input type="text" value="I am human" style="width:200px;height:40px">',
  ]) {
    assert.equal(markerPage(page('Welcome', `<p>${FILLER}</p>${html}`)), null, html);
  }
});

test('control rule: the control must be drawn: 12px at least, visible, opaque and in the window', () => {
  const ctl = (style: string) => page('Welcome', `<p>${FILLER}</p><div role="checkbox" aria-label="I am human" style="${style}"></div>`);
  assert.ok(isWall(ctl('width:12px;height:12px')));
  assert.ok(!isWall(ctl('width:11px;height:300px')));
  assert.ok(!isWall(ctl('width:300px;height:11px')));
  assert.ok(!isWall(ctl('width:300px;height:70px;opacity:0')));
  assert.ok(!isWall(ctl('width:300px;height:70px;visibility:hidden')));
  assert.ok(!isWall(ctl('width:300px;height:70px;display:none')));
  assert.ok(!isWall(ctl('width:300px;height:70px;position:absolute;left:-9999px')));
  assert.ok(!isWall(page('Welcome', `<div hidden><button>I am human</button></div>`)));
});

test('an ordinary page is not a challenge', () => {
  assert.equal(markerPage(page('WordPress.com: Build a Site', `<p>${'Build a site. '.repeat(200)}</p><button aria-label="Search" style="width:40px;height:40px"></button>`)), null);
});

test("a page whose title only mentions captchas (a vendor's own home page) is not a challenge", () => {
  assert.equal(markerPage(page('hCaptcha: Real-Time Bot Detection &amp; Fraud Prevention', `<p>${FILLER}</p>`)), null);
});

test('each Layer A rule names itself, so a weak signal can be told from a certain one', () => {
  assert.equal(detectLoginWall(baseInput({ doc: docWithCallout('https://x.test/', '403 Forbidden') }))?.signal, 'hard-block');
  assert.equal(detectLoginWall(baseInput({ html: '<form><input type="password"></form>' }))?.signal, 'password-form');
  assert.equal(detectLoginWall(baseInput({ landedUrl: 'https://x.test/login' }))?.signal, 'login-path');
  const thin = emptyDocument('https://x.test/');
  thin.blocks.push({ type: 'paragraph', inlines: [{ type: 'text', text: 'Sign in' }] });
  assert.equal(detectLoginWall(baseInput({ doc: thin }))?.signal, 'thin');
});
