/**
 * Page-reading problems in the acting loop (python-zip-strict, python-print-sep, covered clicks,
 * a blank Booking page, an empty first IMDb read, a books.toscrape "next" that looked like it did not advance).
 *
 * Each case runs the real, compiled buildDigest / executeAction under the real Electron binary against a local
 * fixture copied in spirit from the page (test/fixtures/act-bench-misreads), and asserts on what the model would be
 * shown. Like test/act-iframe-digest.test.ts it cannot import addons/assistant/main/electron/actuate.ts under plain tsx.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { buildElectron, removeBuild, runProbe } from './support/electron-probe.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.join(here, 'fixtures', 'act-bench-misreads');
const repoRoot = path.join(here, '..');
let build: string | undefined;

let server: Server;
let out: string;

const line = <T>(label: string): T => {
  const m = out.match(new RegExp(`^${label}:(.*)$`, 'm'));
  assert.ok(m, `no ${label} line in probe output:\n${out}`);
  return JSON.parse(m![1]!) as T;
};

before(async () => {
  build = buildElectron(repoRoot, 'act-bench');
  server = createServer((req, res) => {
    const file = (req.url ?? '/').split('?')[0]!.split('#')[0]!;
    // A subresource that never arrives: the page's load never finishes.
    if (file === '/never') return;
    // The second page of the list answers slowly, like a real server under load.
    setTimeout(() => {
      try {
        const bytes = readFileSync(path.join(fixturesDir, file));
        if (file.endsWith('.pdf')) {
          res.writeHead(200, { 'content-type': 'application/pdf' });
          res.end(bytes);
          return;
        }
        // __PORT__ lets a fixture frame this server by another host name, which makes the frame cross-origin.
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(bytes.toString().replace(/__PORT__/g, String((server.address() as { port: number }).port)));
      } catch {
        res.writeHead(404);
        res.end('not found');
      }
    }, file === '/list-2.html' ? 800 : 0);
  });
  const port = await new Promise<number>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port));
  });
  // Async spawn: the fixture server shares this event loop.
  // About 85 s alone in the cloud, most of it the deliberate load and blank-page waits; the limit leaves room for a full parallel run.
  out = await runProbe(path.join(fixturesDir, 'probe.mjs'), [`http://127.0.0.1:${port}`], { cwd: repoRoot, build, timeoutMs: 300_000 });
});

after(() => {
  removeBuild(build);
  server?.closeAllConnections();
  server?.close();
});

// 1. python-zip-strict: the note that answers the goal sits past the end of the screen's text.
test('a long reference page: the excerpt reaches the "Changed in version 3.10" note of the entry jumped to, from the goal\'s words', () => {
  const excerpt = line<string>('ZIP');
  assert.match(excerpt, /Changed in version 3\.10: Added the strict argument\./);
});

test('the excerpt says when the page continues below, so the model knows to scroll', () => {
  assert.match(line<string>('ZIP'), /page continues below/);
});

// 2. python-print-sep: a signature just under the jump target is not skipped.
test("a signature's quotes and spaces survive: sep=' ' is in the excerpt, with or without a goal", () => {
  assert.ok(line<string>('SEP').includes("sep = ' '") || line<string>('SEP').includes("sep=' '"), line<string>('SEP').slice(0, 400));
  assert.ok(line<string>('SEP_NOGOAL').includes("' '"), `no goal: ${line<string>('SEP_NOGOAL').slice(0, 400)}`);
});

// 3. Covered clicks.
test('a click under a consent banner names the banner and points at the decline control, not "something"', () => {
  const c = line<{ first: string; again: string; afterClose: string; bannerGone: boolean }>('COVER');
  assert.match(c.first, /covered by "We value your privacy"/);
  assert.match(c.first, /its close control is ref e\d+ \("Reject non-essential"\)/);
  assert.equal(c.afterClose, 'clicked', 'the named ref is one the model can click');
  assert.equal(c.bannerGone, true);
});

test('the same covered target clicked again is told plainly it is still covered and what to click', () => {
  const c = line<{ again: string }>('COVER');
  assert.match(c.again, /still covered by "We value your privacy"/);
  assert.match(c.again, /click ref e\d+ \("Reject non-essential"\) to close it first/);
});

test('a dialog whose hit point is a bare image is named by its label and its close button is found', () => {
  const c = line<{ modal: string }>('COVER');
  assert.match(c.modal, /covered by "Newsletter signup"/);
  assert.match(c.modal, /close control is ref e\d+ \("Close dialog"\)/);
  assert.doesNotMatch(c.modal, /something/);
});

// Covered-click false positives: each of these was refused as "covered" although a person can click it.
test('a checkbox is not "covered" by its own label', () => {
  const r = line<{ checkbox: { err: string | null; title: string } }>('NOTCOVERED').checkbox;
  assert.equal(r.err, null);
  assert.equal(r.title, 'japan on');
});

test("a banner's close button is not \"covered\" by a layer of the same banner that forwards the click", () => {
  const r = line<{ banner: { err: string | null; title: string } }>('NOTCOVERED').banner;
  assert.equal(r.err, null);
  assert.equal(r.title, 'banner closed');
});

test("a dialog's close button over a sticky header, after the page scrolled, is clickable", () => {
  const r = line<{ dialog: { err: string | null; title: string } }>('NOTCOVERED').dialog;
  assert.equal(r.err, null);
  assert.equal(r.title, 'dialog closed');
});

test('a shadow-DOM button with slotted text is not "covered" by its own slotted label', () => {
  const r = line<{ slotted: { err: string | null; title: string } }>('NOTCOVERED').slotted;
  assert.equal(r.err, null);
  assert.equal(r.title, 'slotted clicked');
});

// 4. Booking: nothing at all.
test('a page with no title, no text and no controls is a wall handed to the person, not an empty digest for the model', () => {
  const b = line<{ early: unknown; seen: string[]; finished: { excerpt: string } | string }>('BLANK');
  assert.equal(b.early, 'pending', 'buildDigest holds for the person instead of returning the blank page');
  assert.ok(b.seen.some((e) => /^wall-detected:challenge:.*blank/.test(e)), `got: ${JSON.stringify(b.seen)}`);
  assert.deepEqual(typeof b.finished === 'string' ? b.finished : b.finished.excerpt.includes('Search results appeared'), true);
});

// Blank-page wall: only an HTML page that is empty all through. Each of these is a legitimate page with no words of its own.
test('a bare PDF address is not a blank page: no wall, no hand-off', () => {
  const r = line<{ got: unknown; wallEvents: string[]; ms: number }>('PDF');
  assert.notEqual(r.got, 'pending', 'buildDigest returned instead of holding for the person');
  assert.deepEqual(r.wallEvents, []);
});

test('a page whose only content is a cross-origin frame is not a blank page', () => {
  const r = line<{ got: { excerpt: string; names: string[] } | string; wallEvents: string[] }>('FRAMEONLY');
  assert.deepEqual(r.wallEvents, []);
  assert.ok(typeof r.got !== 'string' && r.got.names.includes('Press'), `got: ${JSON.stringify(r.got)}`);
  assert.match((r.got as { excerpt: string }).excerpt, /Hello from inside the frame/);
});

test('a frameset page (the-internet nested_frames) is not a blank page: no wall, and the words in its frames are read', () => {
  const r = line<{ got: { excerpt: string } | string; wallEvents: string[] }>('FRAMESET');
  assert.deepEqual(r.wallEvents, []);
  assert.ok(typeof r.got !== 'string', `got: ${JSON.stringify(r.got)}`);
  assert.match((r.got as { excerpt: string }).excerpt, /MIDDLE/);
});

test('about:blank is not a blank page to hand over', () => {
  const r = line<{ got: unknown; wallEvents: string[] }>('ABOUTBLANK');
  assert.notEqual(r.got, 'pending');
  assert.deepEqual(r.wallEvents, []);
});

test('a page that stays blank ends the run with a "page stayed blank" error after its own short ceiling, not the login wall\'s ten minutes', () => {
  const r = line<{ err: string | null; ceilEvents: string[]; ms: number }>('BLANKCEILING');
  assert.match(r.err ?? 'no error', /the page stayed blank/);
  assert.ok(r.ceilEvents.some((e) => /^wall-detected:challenge/.test(e)) && r.ceilEvents.some((e) => e.startsWith('wall-timeout')), JSON.stringify(r.ceilEvents));
  assert.ok(r.ms < 15_000, `took ${r.ms}ms`);
});

// Layer A (the start of a run): weak and waived login walls.
test('a thin page with a Sign in link that fills in a moment after load is not a login wall', () => {
  const r = line<{ done: string; wallEvents: string[] }>('THINFILLS');
  assert.deepEqual(r.wallEvents, []);
  assert.equal(r.done, 'returned');
});

test('a page that stays thin with a Sign in link is still handed to the person as a login wall', () => {
  const r = line<{ done: string; wallEvents: string[] }>('THINSTAYS');
  assert.equal(r.done, 'pending', 'the run holds for the person');
  assert.ok(r.wallEvents.some((e) => /^wall-detected:login:thin page/.test(e)), JSON.stringify(r.wallEvents));
});

test('a sign-in page the goal supplies the username and password for starts the run without a hand-off', () => {
  const r = line<{ done: string; wallEvents: string[] }>('LOGINGOAL');
  assert.deepEqual(r.wallEvents, []);
  assert.equal(r.done, 'returned');
});

test('the same sign-in page without a login in the goal is still a wall', () => {
  const r = line<{ done: string; wallEvents: string[] }>('LOGINNOGOAL');
  assert.equal(r.done, 'pending');
  assert.ok(r.wallEvents.some((e) => /^wall-detected:login:a password field/.test(e)), JSON.stringify(r.wallEvents));
});

test('a sign-up form (two password fields) is still a wall even when the goal gives a login', () => {
  const r = line<{ done: string; wallEvents: string[] }>('SIGNUPGOAL');
  assert.equal(r.done, 'pending');
  assert.ok(r.wallEvents.some((e) => /^wall-detected:login:a password field/.test(e)), JSON.stringify(r.wallEvents));
});

test('a thin shell that builds a sign-up form (two password fields) during the wait is a wall even when the goal gives a login', () => {
  const r = line<{ done: string; wallEvents: string[] }>('THINSIGNUP');
  assert.equal(r.done, 'pending', 'the run holds for the person');
  assert.ok(r.wallEvents.some((e) => /^wall-detected:login:/.test(e)), JSON.stringify(r.wallEvents));
});

test('a goal that only asks about the username and password rules does not waive the login wall', () => {
  const r = line<{ done: string; wallEvents: string[] }>('LOGINASKS');
  assert.equal(r.done, 'pending');
  assert.ok(r.wallEvents.some((e) => /^wall-detected:login:a password field/.test(e)), JSON.stringify(r.wallEvents));
});

// 5. IMDb: first read empty because the page is still filling in.
test('a page still filling in is waited for (bounded) and read again before the model sees an empty digest', () => {
  const s = line<{ names: string[]; excerpt: string }>('SLOWFILL');
  assert.ok(s.names.includes('Rate this'), `got: ${JSON.stringify(s)}`);
  assert.match(s.excerpt, /IMDb rating 9\.3/);
});

// 6. books.toscrape: a next link that navigates a beat late, and one that does nothing.
test('a link whose page navigates after a delay is waited for, so the next digest is the new page', () => {
  const n = line<{ err: string | null; url: string; title: string }>('NEXT');
  assert.equal(n.err, null);
  assert.match(n.url, /list-2\.html$/);
});

test('a link that changes nothing is reported plainly, within a bounded wait', () => {
  const n = line<{ err: string | null; ms: number }>('NOOP');
  assert.match(n.err ?? 'no error', /the click did not change the page \(same URL and content\)/);
  assert.ok(n.ms < 6000, `took ${n.ms}ms`);
});

// (a) A ref the page dropped when it re-rendered.
test('a ref the live page lost is found again by role and name instead of costing the model a turn', () => {
  const s = line<{ err: string | null; title: string }>('STALE');
  assert.equal(s.err, null);
  assert.equal(s.title, 'clicked');
});

// Several elements share the lost ref's role and name: acting on the first would be a guess.
test('a lost ref whose role and name match three buttons is refused with the page as it is now, and none of them is clicked', () => {
  const d = line<{ count: number; err: string | null; title: string }>('DUPS');
  assert.equal(d.count, 3);
  assert.match(d.err ?? 'no error', /the page changed and 3 elements match button "Add"/);
  assert.match(d.err ?? '', /ref=e\d+ button "Add"/, 'the fresh digest rides on the error');
  assert.equal(d.title, 'dups', 'no button was clicked');
});

// A banner that is itself a plain absolute layer, in a fixed app shell that also holds the target.
test('a click under a low-z-index absolute banner inside a fixed app shell is reported as covered', () => {
  const r = line<{ err: string | null; title: string }>('SHELLBANNER');
  assert.match(r.err ?? 'no error', /covered by "Weekly deals"/);
  assert.equal(r.title, 'app shell');
});

test("a click on a sticky header's button under a plain layer laid over the whole fixed app shell is reported as covered", () => {
  const r = line<{ err: string | null; title: string }>('SHELLSTICKY');
  assert.match(r.err ?? 'no error', /covered by "We use cookies/);
  assert.equal(r.title, 'sticky shell');
});

test('a footer heading with no role whose script opens its list (the pointing hand its only sign) is listed, and clicking it opens the list', () => {
  const r = line<{ support: { role: string; name: string } | null; supportClick: string; opened: boolean }>('CLICKTEXT');
  assert.deepEqual(r.support, { role: 'clickable', name: 'Support' });
  assert.equal(r.supportClick, 'clicked');
  assert.equal(r.opened, true);
});

test('text inside a link that shows the pointing hand too is listed once, as the link; plain text is not listed', () => {
  const r = line<{ shop: string[]; deals: string[]; plain: number }>('CLICKTEXT');
  assert.deepEqual(r.shop, ['link']);
  assert.deepEqual(r.deals, ['link']);
  assert.equal(r.plain, 0);
});

test('text inside a clickable box that inherits its pointing hand is part of the box, not a second control', () => {
  const r = line<{ box: string[] }>('CLICKTEXT');
  assert.equal(r.box.length, 1);
});

test("a fixed header's drawn links are listed at the end of the page though its undrawn flyout of a hundred links comes first", () => {
  const r = line<{ count: number; header: string[]; flyout: number }>('FLYOUT');
  assert.deepEqual(r.header, ['Home', 'Shop', 'Help']);
  assert.equal(r.count, 200);
  // The flyout's links come after the drawn stories in the window, so none is listed.
  assert.equal(r.flyout, 0);
});

test("a page drawn whole in a fixed shell lists from the page's first control, though a same-origin frame follows its links", () => {
  const r = line<{ count: number; first: boolean; middle: boolean; frame: boolean }>('SHELLFRAME');
  assert.equal(r.first, true);
  // Past the places the always-listed layer controls take: the window itself starts at the first link.
  assert.equal(r.middle, true);
  assert.equal(r.count, 200);
});

test('two hundred text tiles that only show the pointing hand do not push the links out of the 200 elements', () => {
  const r = line<{ count: number; links: number; tiles: number; hidden: number }>('POINTERFLOOD');
  assert.equal(r.links, 180);
  // The closed section's opener is a drawn control too; the tiles take the places left, ahead of the section's hidden links.
  assert.equal(r.tiles, 19);
  assert.equal(r.hidden, 0);
  assert.equal(r.count, 200);
});

test('the pointing hand on the body, or on a label whose control is listed, adds no control', () => {
  assert.deepEqual(line<string[]>('POINTERBODY'), []);
  assert.deepEqual(line<string[]>('POINTERLABEL'), []);
});

test("a fixed banner last in the body keeps its places when another origin's frame adds 60 links", () => {
  const r = line<{ count: number; banner: string[]; frameLinks: number; leaked: boolean }>('FRAMECUT');
  assert.deepEqual(r.banner, ['Accept all', 'Reject all', 'Cookie settings']);
  assert.equal(r.frameLinks, 60);
  assert.equal(r.count, 200);
  assert.equal(r.leaked, false);
});

test("a link the goal names far down the page keeps its place when another origin's frame adds 60 links", () => {
  const r = line<{ count: number; pinned: boolean; frameLinks: number }>('FRAMEPIN');
  assert.equal(r.pinned, true);
  assert.equal(r.frameLinks, 60);
  assert.equal(r.count, 200);
});

test("a link the goal names that sits in the window but off screen keeps its place when another origin's frame adds 60 links", () => {
  const r = line<{ count: number; named: boolean; frameLinks: number }>('FRAMEGOAL');
  assert.equal(r.named, true);
  assert.equal(r.frameLinks, 60);
});

test("a pinned hidden link and the button that opens its list, far down the page, keep their places when another origin's frame adds 60 links", () => {
  const r = line<{ careers: boolean; opener: boolean; frameLinks: number }>('FRAMEOPENER');
  assert.equal(r.careers, true);
  assert.equal(r.opener, true);
  assert.equal(r.frameLinks, 60);
});

test("a link the goal names keeps its place when another origin's frame adds 60 links to a page of fewer than 200 controls", () => {
  const r = line<{ named: boolean; banner: number; frameLinks: number }>('FRAMESMALL');
  assert.equal(r.named, true);
  assert.equal(r.banner, 2);
  assert.equal(r.frameLinks, 60);
});

test("two links of the goal's name, one in the window but far from the screen, both keep their places under a frame's controls", () => {
  const r = line<{ more: number; frameLinks: number }>('FRAMEMORE');
  assert.equal(r.more, 2);
  assert.equal(r.frameLinks, 60);
});

test('a sticky sidebar of 120 drawn links is listed whole beside the page, whichever comes first in it', () => {
  for (const label of ['SIDEBARFIRST', 'SIDEBARLAST']) {
    const r = line<{ side: number; stories: number }>(label);
    assert.equal(r.side, 120, `${label}: sidebar links`);
    assert.ok(r.stories >= 70, `${label}: stories ${r.stories}`);
  }
});

test('controls under zero-size wrappers that clip nothing of them (a fixed banner, an absolute control, a display:contents wrapper) are listed', () => {
  assert.deepEqual(line<string[]>('CLIPCASES'), ['Banner A', 'Banner B', 'Banner C']);
});

test('a drawn fixed layer of 300 links takes the places before the page links it covers, and those go before any link far below', () => {
  const r = line<{ count: number; stories: number; layer: number; far: number }>('CROWDDRAWN');
  assert.ok(r.layer >= 150, `layer ${r.layer}`);
  assert.ok(r.stories < 30, `stories ${r.stories}`);
  assert.equal(r.layer + r.stories, 200);
  assert.equal(r.far, 0);
});

test('the links of a fixed menu that are built as a link around a block are listed after 400 stories', () => {
  const r = line<{ cards: number }>('CARDLINKS');
  assert.equal(r.cards, 10);
});

test('the links of a fixed layer inside a shadow root are listed after 400 stories', () => {
  const r = line<{ shadow: number }>('SHADOWLAYER');
  assert.equal(r.shadow, 8);
});

test('the buttons of a fixed web component whose labels are slotted light-DOM text are listed after 400 stories', () => {
  assert.equal(line<{ slotted: number }>('SLOTTEDBANNER').slotted, 3);
});

test('a fixed banner button under a chat bubble is still listed after 400 stories', () => {
  assert.deepEqual(line<{ banner: string[] }>('COVEREDBANNER').banner.sort(), ['Banner accept', 'Banner reject', 'Banner settings']);
});

test('when the page links on screen are more than a hundred, a fixed layer of 150 links still keeps a hundred of the places', () => {
  const r = line<{ count: number; layer: number; stories: number }>('LAYERFLOOR');
  assert.equal(r.layer, 100);
  assert.equal(r.stories, 100);
  assert.equal(r.count, 200);
});

test('controls in fixed layers that nothing shows (opacity 0, clipped to no height) do not take the places of the links on screen', () => {
  const r = line<{ stories: number }>('CROWD');
  assert.equal(r.stories, 130);
});

test("a closed section's links go before any drawn link when another origin's frame takes places, though they sit nearest the screen", () => {
  const r = line<{ count: number; hidden: number; stories: number; frameLinks: number }>('FRAMEHIDDEN');
  assert.equal(r.hidden, 0);
  assert.ok(r.stories >= 139, `stories ${r.stories}`);
  assert.equal(r.frameLinks, 60);
});

test('a sticky nav of ninety drawn links is listed whole, at the top of the page and further down', () => {
  assert.equal(line<{ nav: number }>('STICKYNAV_TOP').nav, 90);
  assert.equal(line<{ nav: number }>('STICKYNAV_DOWN').nav, 90);
});

test("scrolled to the footer of a long page under a fixed header, the digest's 200 elements are the footer's end of the page, every closed section's opener among them", () => {
  const r = line<{ count: number; footer: string[]; lastStory: boolean; firstStory: boolean; header: boolean; sticky: boolean }>('FOOTERWINDOW');
  assert.equal(r.count, 200);
  // The hundred hidden links of each closed section before it do not use up the window.
  assert.deepEqual(r.footer, ['summary Help', 'summary Company', 'summary Services', 'summary Abonnement']);
  assert.equal(r.lastStory, true);
  assert.equal(r.firstStory, false);
  // Drawn stories fill the window, above the screen too (the page ends here); no closed section's hidden link is in it.
  const w = line<{ hiddenLinks: number; stories: number }>('FOOTERWINDOW');
  assert.equal(w.hiddenLinks, 0);
  assert.ok(w.stories >= 180, `stories ${w.stories}`);
  // The fixed header is on screen too, and still listed.
  assert.equal(r.header, true);
  // So is the sticky bar under it.
  assert.equal(r.sticky, true);
});

test('a goal-named control above the footer window is pinned without costing the footer its openers or the page its last stories', () => {
  const r = line<{ count: number; firstStory: boolean; footer: string[]; lastStory: boolean; header: boolean; sticky: boolean }>('FOOTERGOAL');
  assert.equal(r.firstStory, true);
  assert.ok(r.count <= 200 + 1, 'the pin replaces a slot, it does not grow the list');
  assert.deepEqual(r.footer, ['summary Help', 'summary Company', 'summary Services', 'summary Abonnement']);
  assert.equal(r.lastStory, true);
  assert.equal(r.header, true);
  assert.equal(r.sticky, true);
});

test('a goal-named control in a closed section is listed with the control that opens that section, though drawn links fill the window', () => {
  for (const where of ['TOP', 'BOTTOM']) {
    const r = line<{ count: number; careers: boolean; opener: boolean }>('PINOPENER_' + where);
    assert.equal(r.careers, true, `${where}: the named control is listed`);
    assert.equal(r.opener, true, `${where}: its section's opener is listed`);
    assert.ok(r.count <= 200 + 1, `${where}: the pin replaces slots: ${r.count}`);
  }
});

test('scrolling past the end of the page says so', () => {
  assert.match(line<string>('SCROLLEND'), /already at the bottom/);
});

test('text a click opens far from the screen\'s place in the page (a menu drawn over the page from the end of the document) is in the next digest', () => {
  assert.doesNotMatch(line<string>('REVEAL_BEFORE'), /Manage Your Example ID/);
  assert.match(line<string>('REVEAL'), /newly shown by your last action[^\]]*Manage Your Example ID Example Store Account Example Cloud Settings \$129\.99/);
  assert.doesNotMatch(line<string>('REVEAL'), /newly shown[^\]]*(Updated \d+ seconds ago|Markets at|Slide|Feed story|Someone in Ohio|Live score)/);
});

test('an action that brings nothing new onto the page adds no "newly shown" text, though tickers, a carousel and a feed keep changing', () => {
  assert.doesNotMatch(line<string>('REVEAL_AGAIN'), /newly shown/);
});

test('an action right after a read waits until the page has been watched a second, and no longer than that', () => {
  const { quick, later } = line<{ quick: number; later: number }>('WATCH_WAIT');
  assert.ok(quick >= 900 && quick < 1500, `quick ${quick}`);
  assert.ok(later < 300, `later ${later}`);
});

test('a page that navigates away just before an action does not stall it', () => {
  assert.ok(line<number>('WATCH_NAV') < 3000, `took ${line<number>('WATCH_NAV')} ms`);
});

test('a toast like one seen coming and going under <body> is churn, not newly shown', () => {
  assert.doesNotMatch(line<string>('QUIET_TOAST'), /newly shown/);
});

test('an element re-rendered in place by one of its kind is not newly shown', () => {
  assert.doesNotMatch(line<string>('QUIET_SWAP'), /newly shown/);
});

test('a bare figure on its own is not newly shown (a price beside words still is: see the menu test)', () => {
  assert.doesNotMatch(line<string>('QUIET_FIGURE'), /newly shown/);
});

test('a panel opened inside a body child that was already on the page is newly shown, whatever came and went beside it', () => {
  assert.match(line<string>('QUIET_APP'), /newly shown[^\]]*App panel opened with shipping details/);
});

test('a menu with more text than the rest of the page is newly shown, while a view that replaces the page is not', () => {
  assert.match(line<string>('QUIET_BIGMENU'), /newly shown[^\]]*Language choice 0 Language choice 1/);
  assert.doesNotMatch(line<string>('QUIET_REPLACE'), /newly shown/);
});

test('a link whose label leaves out its words on screen is named by those words, the label after them', () => {
  const names = line<string[]>('LANGLINKS');
  assert.ok(names.includes("Afrikaans (Example's homepage)"), names.join(' | '));
  assert.ok(names.includes("Español (Example's homepage)"), names.join(' | '));
  assert.ok(names.includes('Open navigation menu'), 'a label holding the words on screen is kept');
  assert.ok(names.includes('Close dialog'), 'a symbol is not words: the label is kept');
});

test('the "newly shown" note is said once: the next digest does not repeat it', () => {
  assert.doesNotMatch(line<string>('REVEAL_REPEAT'), /newly shown/);
});

test('when the screen starts just under a long heading, the excerpt starts at the heading, not part way through it', () => {
  assert.match(line<string>('LINESTART'), /^Tech Partners: a curation and creative layer/);
});

test('a control the goal names is listed though the page has more controls than the window holds', () => {
  const r = line<Record<string, string[]>>('GOALPIN');
  assert.ok(r.none!.length >= 150 && !r.none!.includes('Company'), `without a goal the footer is past the window: ${r.none!.length}`);
  assert.ok(r.quoted!.includes('Company'), 'named in quotes');
  assert.ok(r.plain!.includes('Company'), 'named in plain words, any case');
  assert.ok(r.inner!.includes('Careers') && r.inner!.includes('Company'), 'a hidden link the goal names, and the menu that opens it');
  assert.ok(!r.wordPart!.includes('Company'), 'not a name found only inside a longer word');
  assert.ok(r.nonLatin!.includes('日本経済新聞社について'), 'a name in any script');
  assert.ok(r.nonLatinPlain!.includes('日本経済新聞社について'), 'unquoted, in a script written without spaces');
  const inner = r.innerOnly as unknown as { names: string[]; count: number; opener: boolean };
  assert.ok(inner.names.includes('Careers') && inner.opener === true, `the hidden link and a listed opener: ${JSON.stringify({ opener: inner.opener, count: inner.count })}`);
  assert.ok(inner.count <= 200, `the list stays within the cap: ${inner.count}`);
  assert.equal(r.more as unknown as number, 1, 'one control per name, however many the page has');
});

test('pinning makes room from controls off the screen, never from those on it', () => {
  const names = line<string[]>('GOALPIN_BOTTOM');
  assert.ok(names.includes('Careers'), 'the on-screen footer link the goal names stays');
  assert.ok(names.includes('Company'), 'the off-screen header control the goal names is added');
});

test('a page whose load never finishes is read after the load ceiling, not waited on for good', () => {
  const r = line<{ ms: number; title: string; next: string | null; nextTitle: string; actNext: string | null; afterAct: string; never: string | null; neverMs: number; freshNever: string | null }>('LOADCEILING');
  assert.ok(r.ms >= 1400 && r.ms < 6000, `navigate returned after ${r.ms} ms`);
  assert.equal(r.title, 'Stalled load');
  assert.equal(r.next, null, `the next navigation in the same window succeeds: ${r.next}`);
  assert.equal(r.nextTitle, 'Short');
  assert.equal(r.actNext, null, `the model's navigate action succeeds too: ${r.actNext}`);
  assert.match(r.afterAct, /stall\.html$/);
  assert.equal(r.never, null, `a start page that never answers is not an error: ${r.never}`);
  assert.ok(r.neverMs < 6000, `and is waited on only to the ceiling: ${r.neverMs} ms`);
  assert.equal(r.freshNever, null, `nor in a fresh window, which has no URL yet: ${r.freshNever}`);
});

test('a navigation over a page still loading is not failed by that load\'s abort', () => {
  const r = line<{ overLoading: string | null; overLoadingTitle: string }>('LOADCEILING');
  assert.equal(r.overLoading, null, `navigate over a loading page: ${r.overLoading}`);
  assert.equal(r.overLoadingTitle, 'Short');
});

test('a challenge that passes on its own is waited out, never handed to the person', () => {
  const r = line<{ res: { title: string } | string; evs: string[]; ms: number }>('CHECKPASSES');
  assert.deepEqual(r.evs, [], `no hand-off: ${JSON.stringify(r.evs)}`);
  assert.equal(typeof r.res === 'object' && r.res.title, 'Front page');
  assert.ok(r.ms >= 1000, `the digest waited for the check to pass: ${r.ms} ms`);
});

test('a challenge still there after the settle wait is handed to the person', () => {
  const r = line<{ res: unknown; evs: string[]; ms: number }>('CHECKSTAYS');
  assert.ok(r.evs.includes('wall-detected:challenge'), JSON.stringify(r.evs));
  assert.ok(r.ms >= 2900, `handed over only after the settle wait: ${r.ms} ms`);
});
