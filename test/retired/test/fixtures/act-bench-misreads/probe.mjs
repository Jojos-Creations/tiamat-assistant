// Runs under the REAL Electron binary. Drives the real, compiled buildDigest / executeAction against local fixtures
// that copy, in spirit, the pages the act-loop bench misread, printing one `LABEL:json` line per case.
// See test/act-bench-misreads.test.ts.
import { app, BrowserWindow } from 'electron';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL as builtUrl } from 'node:url';
import { join as builtJoin } from 'node:path';
// The compiled electron/ this run's test built for it alone (ELECTRON_BUILD_DIR, set by test/support/electron-probe.ts).
const built = (file) => builtUrl(builtJoin(process.env.ELECTRON_BUILD_DIR, file)).href;
await (await import(builtUrl(builtJoin(process.cwd(), 'test/support/lent-library.mjs')).href)).lendBuilt(process.env.ELECTRON_BUILD_DIR);
const { buildDigest, executeAction, markShownBeforeAction, navigate, onWallEvent, setBlankHandoffMaxWaitMs, setChallengeSettleMs, setLoadCeilingMs } = await import(built('addons/assistant/main/electron/actuate.js'));

// A wall hand-off would show the window; a test run must never put one on screen. Never touch the real profile either.
for (const name of ['show', 'showInactive', 'focus', 'moveTop']) BrowserWindow.prototype[name] = () => {};
app.setPath('userData', mkdtempSync(join(tmpdir(), 'sb-misreads-')));

const base = process.argv[2];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = (label, value) => console.log(`${label}:${JSON.stringify(value)}`);
const open = async (path) => {
  const win = new BrowserWindow({ show: false, width: 390, height: 700, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
  await win.loadURL(`${base}/${path}`);
  return win;
};
const attempt = async (fn) => {
  try {
    await fn();
    return null;
  } catch (err) {
    return String(err.message);
  }
};

async function main() {
  await app.whenReady();
  app.on('window-all-closed', () => {});

  // Long reference page, jumped to an entry by its #anchor.
  let win = await open('docs.html#zip');
  await sleep(400);
  out('ZIP', (await buildDigest(win.webContents, undefined, 'Find in which Python version the strict argument was added to the built-in zip() function, according to the official docs, and report the version.')).excerpt);
  win.destroy();
  win = await open('docs.html#print');
  await sleep(400);
  out('SEP', (await buildDigest(win.webContents, undefined, "Find the documentation for Python's built-in print() function and report the default value of its sep parameter.")).excerpt);
  out('SEP_NOGOAL', (await buildDigest(win.webContents)).excerpt);
  win.destroy();

  // Covered clicks.
  win = await open('overlay.html');
  const wc = win.webContents;
  const d1 = await buildDigest(wc);
  const buy = d1.elements.find((e) => e.name === 'Buy now');
  const sub = d1.elements.find((e) => e.name === 'Subscribe');
  const first = await attempt(() => executeAction(wc, { type: 'click', ref: buy.ref }));
  const again = await attempt(() => executeAction(wc, { type: 'click', ref: buy.ref }));
  const closeRef = /its close control is ref (e\d+)|click ref (e\d+)/.exec(first ?? '');
  const ref = closeRef?.[1] ?? closeRef?.[2];
  // The model chooses to click the control the message named; the banner goes away.
  let afterClose = 'no ref named';
  if (ref) afterClose = (await attempt(() => executeAction(wc, { type: 'click', ref }))) ?? 'clicked';
  // The banner's own click handler removes it a beat after the click lands, later still in a loaded container.
  let bannerGone = false;
  for (const until = Date.now() + 10_000; !bannerGone && Date.now() < until; await sleep(50)) {
    bannerGone = await wc.executeJavaScript(`!document.getElementById('consent')`);
  }
  await wc.executeJavaScript(`document.getElementById('modal').style.display = 'block'`);
  const modal = await attempt(() => executeAction(wc, { type: 'click', ref: sub.ref }));
  out('COVER', { first, again, afterClose, bannerGone, modal });
  win.destroy();

  // Controls that look covered but are not: a label over its own checkbox, a banner's own layers over its Close,
  // a dialog's close button over the sticky header, a shadow-DOM button with slotted text.
  win = await open('not-covered.html');
  await win.webContents.executeJavaScript(`window.scrollTo(0, 500); document.getElementById('dlg').style.display = 'block'`);
  await sleep(100);
  const nc = await buildDigest(win.webContents);
  const byName = (n) => nc.elements.find((e) => e.name === n);
  const tryClick = async (name, extra) => {
    const el = byName(name) ?? nc.elements.find((e) => e.role === 'button' && e.name === '');
    if (!el) return { err: `no element ${name}`, title: win.webContents.getTitle() };
    if (extra) await win.webContents.executeJavaScript(extra);
    const err = await attempt(() => executeAction(win.webContents, { type: 'click', ref: el.ref }));
    await sleep(100);
    return { err, title: win.webContents.getTitle() };
  };
  const result = {};
  result.checkbox = await tryClick('Japan');
  result.banner = await tryClick('Close banner');
  result.dialog = await tryClick('Close offer');
  result.slotted = await tryClick('');
  out('NOTCOVERED', result);
  win.destroy();

  // A check that passes on its own is never handed to the person; one that stays is, after the settle wait.
  setChallengeSettleMs(3000);
  for (const [label, path] of [['CHECKPASSES', 'check-passes.html'], ['CHECKSTAYS', 'check-stays.html']]) {
    const cw = await open(path);
    const evs = [];
    const offc = onWallEvent((e) => evs.push(`${e.type}:${e.kind}`));
    const t0 = Date.now();
    const res = await Promise.race([buildDigest(cw.webContents).then((d) => ({ title: d.title })), sleep(6000).then(() => 'pending')]);
    offc();
    out(label, { res, evs, ms: Date.now() - t0 });
    cw.destroy();
  }
  setChallengeSettleMs(5000);
  // A page that is empty: no title, no text, no controls.
  win = await open('blank.html');
  const events = [];
  const stop = onWallEvent((e) => events.push(`${e.type}:${e.kind}:${e.reason}`));
  const pending = buildDigest(win.webContents).then((d) => ({ excerpt: d.excerpt }));
  let early = 'pending';
  await Promise.race([pending.then((v) => { early = v; }), sleep(6500)]);
  const earlyNow = early;
  const seen = [...events];
  // The person (here, the test) clears it: the page fills in and the hand-off ends.
  await win.webContents.executeJavaScript(`document.title = 'Now loaded'; document.body.innerHTML = '<p>Search results appeared</p><button>Open</button>'`);
  const finished = await Promise.race([pending, sleep(6000).then(() => 'never resolved')]);
  stop();
  out('BLANK', { early: earlyNow, seen, finished });
  win.destroy();

  // The blank-page wall is only for an HTML page that is empty all through: a PDF, a page that is all frame and
  // about:blank are not walled, and a page that stays blank ends the run after the (shortened) ceiling.
  for (const [label, path] of [['PDF', 'doc.pdf'], ['FRAMEONLY', 'frame-only.html'], ['FRAMESET', 'frameset.html'], ['ABOUTBLANK', null]]) {
    win = new BrowserWindow({ show: false, width: 390, height: 700, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
    await win.loadURL(path ? `${base}/${path}` : 'about:blank');
    const wallEvents = [];
    const off = onWallEvent((e) => wallEvents.push(`${e.type}:${e.kind}`));
    const t0 = Date.now();
    const got = await Promise.race([buildDigest(win.webContents).then((d) => ({ title: d.title, excerpt: d.excerpt.slice(0, 300), names: d.elements.map((e) => e.name) })), sleep(12000).then(() => 'pending')]);
    off();
    out(label, { got, wallEvents, ms: Date.now() - t0 });
    win.destroy();
  }
  // Layer A at the start of a run: a thin page that fills in, and a sign-in the goal supplies the login for, are not walls.
  const LOGIN_GOAL = 'Log in with username tomsmith and password SuperSecretPassword! and report the message shown.';
  for (const [label, path, goal] of [
    ['THINFILLS', 'spa-shell.html', undefined],
    ['THINSTAYS', 'thin-stays.html', undefined],
    ['LOGINGOAL', 'login-form.html', LOGIN_GOAL],
    ['LOGINNOGOAL', 'login-form.html', 'Log in and report the message shown.'],
    ['SIGNUPGOAL', 'register-form.html', LOGIN_GOAL],
    ['THINSIGNUP', 'thin-late-form.html', LOGIN_GOAL],
    ['LOGINASKS', 'login-form.html', 'What is the minimum password length and username rules on this page?'],
  ]) {
    win = new BrowserWindow({ show: false, width: 390, height: 700, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
    const wallEvents = [];
    const offWall = onWallEvent((e) => wallEvents.push(`${e.type}:${e.kind}:${e.reason}`));
    const done = await Promise.race([navigate(win.webContents, `${base}/${path}`, goal).then(() => 'returned'), sleep(7000).then(() => 'pending')]);
    offWall();
    out(label, { done, wallEvents });
    win.destroy();
  }

  win = await open('blank.html');
  setBlankHandoffMaxWaitMs(2500);
  const ceilEvents = [];
  const offCeil = onWallEvent((e) => ceilEvents.push(`${e.type}:${e.kind}`));
  const ceilStart = Date.now();
  const ceilErr = await attempt(() => buildDigest(win.webContents));
  offCeil();
  setBlankHandoffMaxWaitMs(2 * 60 * 1000);
  out('BLANKCEILING', { err: ceilErr, ceilEvents, ms: Date.now() - ceilStart });
  win.destroy();

  // A page that fills in a moment after load.
  win = await open('slow-fill.html');
  const slow = await buildDigest(win.webContents);
  out('SLOWFILL', { names: slow.elements.map((e) => e.name), excerpt: slow.excerpt });
  win.destroy();

  // A "next" link that navigates a beat later, and a link that does nothing.
  win = await open('list-1.html');
  const l1 = await buildDigest(win.webContents);
  const next = l1.elements.find((e) => e.name === 'next');
  const nextErr = await attempt(() => executeAction(win.webContents, { type: 'click', ref: next.ref }));
  out('NEXT', { err: nextErr, url: win.webContents.getURL(), title: win.webContents.getTitle() });
  win.destroy();
  win = await open('list-1.html');
  const l1b = await buildDigest(win.webContents);
  const noop = l1b.elements.find((e) => e.name === 'same');
  const t0 = Date.now();
  out('NOOP', { err: await attempt(() => executeAction(win.webContents, { type: 'click', ref: noop.ref })), ms: Date.now() - t0 });
  win.destroy();

  // The same fixture's banner is an absolutely positioned layer inside the position:fixed app shell that holds the target.
  win = await open('app-shell-banner.html');
  const sh = await buildDigest(win.webContents);
  const shTarget = sh.elements.find((e) => e.name === 'Target');
  const shErr = await attempt(() => executeAction(win.webContents, { type: 'click', ref: shTarget.ref }));
  out('SHELLBANNER', { err: shErr, title: win.webContents.getTitle() });
  win.destroy();

  // The target sits in a sticky header of the shell, and the banner is a plain layer (no z-index) over the whole shell.
  win = await open('app-shell-sticky.html');
  const st = await buildDigest(win.webContents);
  const stTarget = st.elements.find((e) => e.name === 'Target');
  const stErr = await attempt(() => executeAction(win.webContents, { type: 'click', ref: stTarget.ref }));
  out('SHELLSTICKY', { err: stErr, title: win.webContents.getTitle() });
  win.destroy();

  // Three buttons with the same name, every ref lost.
  win = await open('dups.html');
  const dd = await buildDigest(win.webContents);
  const adds = dd.elements.filter((e) => e.name === 'Add');
  await win.webContents.executeJavaScript(`document.querySelectorAll('[data-sb-ref]').forEach((e) => e.removeAttribute('data-sb-ref'))`);
  const dupErr = await attempt(() => executeAction(win.webContents, { type: 'click', ref: adds[2].ref }));
  out('DUPS', { count: adds.length, err: dupErr, title: win.webContents.getTitle() });
  win.destroy();

  // A ref the page lost when it re-rendered.
  win = await open('stale.html');
  const s1 = await buildDigest(win.webContents);
  const go = s1.elements.find((e) => e.name === 'Go on');
  await win.webContents.executeJavaScript(`document.querySelectorAll('[data-sb-ref]').forEach((e) => e.removeAttribute('data-sb-ref'))`);
  const staleErr = await attempt(() => executeAction(win.webContents, { type: 'click', ref: go.ref }));
  out('STALE', { err: staleErr, title: win.webContents.getTitle() });
  win.destroy();

  // A menu a click opens over the page whose text sits at the end of the document, far past the screen's text.
  win = await open('reveal.html');
  await sleep(200);
  const plain = await buildDigest(win.webContents);
  out('REVEAL_BEFORE', plain.excerpt);
  // The model takes a while to answer; the page's ticker changes meanwhile.
  await sleep(600);
  await executeAction(win.webContents, { type: 'click', ref: plain.elements.find((e) => e.name === 'Account').ref });
  out('REVEAL', (await buildDigest(win.webContents)).excerpt);
  const repeat = await buildDigest(win.webContents);
  out('REVEAL_REPEAT', repeat.excerpt);
  const nothing = repeat.elements.find((e) => e.name === 'Nothing');
  await sleep(600);
  await attempt(() => executeAction(win.webContents, { type: 'click', ref: nothing.ref }));
  await sleep(600);
  out('REVEAL_AGAIN', (await buildDigest(win.webContents)).excerpt);
  // The screen starts just under a long heading: the excerpt starts at the heading, not part way through it.
  await win.webContents.executeJavaScript(`document.getElementById('panel-body').scrollIntoView({ block: 'start' }); true`);
  await sleep(150);
  const stallWin = new BrowserWindow({ show: false, width: 390, height: 700, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
  setLoadCeilingMs(1500);
  const stallStart = Date.now();
  await navigate(stallWin.webContents, `${base}/stall.html`);
  const stallMs = Date.now() - stallStart;
  const stallTitle = (await buildDigest(stallWin.webContents)).title;
  // The same window goes on: a load left at the ceiling must not make the next one fail.
  const stallNext = await attempt(() => navigate(stallWin.webContents, `${base}/short.html`));
  const nextTitle = stallWin.webContents.getTitle();
  const actNext = await attempt(() => executeAction(stallWin.webContents, { type: 'navigate', value: `${base}/stall.html` }));
  const afterAct = stallWin.webContents.getURL();
  // A start page whose document never arrives: past the ceiling the run goes on, with no "Invalid URL".
  const neverStart = Date.now();
  const never = await attempt(() => navigate(stallWin.webContents, `${base}/never`));
  const neverMs = Date.now() - neverStart;
  // The same in a fresh window, which has no URL at all until a first document arrives.
  const freshWin = new BrowserWindow({ show: false, width: 390, height: 700, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
  const freshNever = await attempt(() => navigate(freshWin.webContents, `${base}/never`));
  freshWin.destroy();
  // A page still loading for another reason (a plain loadURL, not one left at the ceiling) when navigate starts.
  stallWin.webContents.loadURL(`${base}/stall.html`).catch(() => {});
  await sleep(700);
  const overLoading = await attempt(() => navigate(stallWin.webContents, `${base}/short.html`));
  const overLoadingTitle = stallWin.webContents.getTitle();
  setLoadCeilingMs(30000);
  out('LOADCEILING', { ms: stallMs, title: stallTitle, next: stallNext, nextTitle, actNext, afterAct, never, neverMs, freshNever, overLoading, overLoadingTitle });
  stallWin.destroy();
  const longWin = await open('long-goal.html');
  const names = async (goal) => (await buildDigest(longWin.webContents, undefined, goal)).elements.map((e) => e.name);
  out('GOALPIN', {
    quoted: await names('On this page, open the "Company" menu and list its first three entries.'),
    plain: await names('open the company menu in the footer'),
    inner: await names('Find the Careers page under the Company menu'),
    wordPart: await names('open the companywide menu'),
    nonLatin: await names('On this page, open the "日本経済新聞社について" section'),
    nonLatinPlain: await names('日本経済新聞社についてを開いてください'),
    innerOnly: await (async () => {
      const d = await buildDigest(longWin.webContents, undefined, 'Find the Careers page');
      const careers = d.elements.find((e) => e.name === 'Careers');
      const opener = careers && /ref (e\d+)/.exec(careers.reveal ?? '');
      return { careers, names: d.elements.map((e) => e.name), count: d.elements.length, opener: opener ? d.elements.some((e) => e.ref === opener[1]) : 'no reveal hint' };
    })(),
    more: (await names('click More details')).filter((n) => n === 'More details').length,
    none: await names(undefined),
  });
  longWin.destroy();
  const bottomWin = await open('long-goal-bottom.html');
  await bottomWin.webContents.executeJavaScript('window.scrollTo(0, document.body.scrollHeight)');
  await sleep(200);
  out('GOALPIN_BOTTOM', (await buildDigest(bottomWin.webContents, undefined, 'Open the Company menu, then go to Careers')).elements.map((e) => e.name));
  bottomWin.destroy();
  out('LINESTART', (await buildDigest(win.webContents)).excerpt);
  // Each filter on its own: the page changes in one way after the mark, with no action, and the next read says so or not.
  const quiet = async (during, after) => {
    await buildDigest(win.webContents);
    if (during) await win.webContents.executeJavaScript(during);
    await markShownBeforeAction(win.webContents);
    await win.webContents.executeJavaScript(after);
    await sleep(100);
    return (await buildDigest(win.webContents)).excerpt;
  };
  // A toast seen coming and going under <body> during the watch, and another after it.
  const toast = (who) => `(() => { const t = document.createElement('div'); t.className = 'note-toast'; t.textContent = '${who} just bought a lamp'; document.body.appendChild(t); return true; })()`;
  out('QUIET_TOAST', await quiet(toast('Someone in Utah') + `; document.querySelector('.note-toast').remove(); true`, toast('Someone in Texas')));
  // The same kind of element re-rendered in place under a steady parent.
  out('QUIET_SWAP', await quiet(null, `document.querySelector('#quote span').replaceWith(Object.assign(document.createElement('span'), { textContent: 'Market cap 101 billion' })); true`));
  // A bare figure drawn into a steady container.
  out('QUIET_FIGURE', await quiet(null, `document.getElementById('figures').innerHTML = '<div><b>$4.01B</b></div>'; true`));
  // A classless body child that was on the page at the mark opens a panel, though a classless div came and went meanwhile.
  out('QUIET_APP', await quiet(`(() => { const d = document.createElement('div'); d.textContent = 'x'; document.body.appendChild(d); d.remove(); return true; })()`,
    `document.getElementById('app').innerHTML = '<p>App panel opened with shipping details</p>'; true`));
  // A menu with more text than the page around it opens, and the page stays: still newly shown.
  out('QUIET_BIGMENU', await quiet(null,
    `document.getElementById('figures').insertAdjacentHTML('afterend', '<ul>' + Array.from({ length: 300 }, (_, i) => '<li>Language choice ' + i + '</li>').join('') + '</ul>'); true`));
  // A new view replaces almost all of the page: not newly shown.
  out('QUIET_REPLACE', await quiet(null, `document.body.innerHTML = '<main><p>A wholly new view of something else</p></main>'; true`));
  // The minimum watch before an action: a full second right after a read, nothing once it has passed.
  await buildDigest(win.webContents);
  let t = Date.now();
  await markShownBeforeAction(win.webContents);
  const quick = Date.now() - t;
  await buildDigest(win.webContents);
  await sleep(1200);
  t = Date.now();
  await markShownBeforeAction(win.webContents);
  out('WATCH_WAIT', { quick, later: Date.now() - t });
  // A page that leaves during that second.
  await buildDigest(win.webContents);
  await win.webContents.executeJavaScript(`setTimeout(() => { location.href = 'short.html'; }, 100); true`);
  t = Date.now();
  await markShownBeforeAction(win.webContents);
  out('WATCH_NAV', Date.now() - t);
  win.destroy();

  // Clickable text with no role: a footer column heading a script listener opens, and text inside links.
  win = await open('clickable-text.html');
  const ct = await buildDigest(win.webContents);
  const support = ct.elements.find((e) => e.name === 'Support');
  let supportClick = 'not listed';
  if (support) supportClick = (await attempt(() => executeAction(win.webContents, { type: 'click', ref: support.ref }))) ?? 'clicked';
  const opened = await win.webContents.executeJavaScript(`!document.getElementById('support-list').hidden`);
  out('CLICKTEXT', {
    support: support ? { role: support.role, name: support.name } : null,
    supportClick,
    opened,
    shop: ct.elements.filter((e) => /Shop the sale/.test(e.name)).map((e) => e.role),
    deals: ct.elements.filter((e) => /Today's deals/.test(e.name)).map((e) => e.role),
    plain: ct.elements.filter((e) => /Free returns/.test(e.name)).length,
    box: ct.elements.filter((e) => /track it/.test(e.name)).map((e) => e.role),
  });
  win.destroy();

  // A fixed header whose flyout has a box on screen but is not drawn: scrolled to the end of the page, the header's
  // drawn links are still listed.
  win = await open('fixed-flyout.html');
  await win.webContents.executeJavaScript('window.scrollTo(0, document.body.scrollHeight); true');
  await sleep(100);
  const ff = await buildDigest(win.webContents);
  out('FLYOUT', {
    count: ff.elements.length,
    header: ['Home', 'Shop', 'Help'].filter((n) => ff.elements.some((e) => e.name === n)),
    flyout: ff.elements.filter((e) => /^Flyout /.test(e.name)).length,
  });
  win.destroy();

  // A page drawn whole in a fixed shell, with a same-origin frame after its links: the window starts at the page's own
  // first control, not in the frame.
  win = await open('shell-iframe.html');
  await sleep(200);
  const si = await buildDigest(win.webContents);
  out('SHELLFRAME', {
    count: si.elements.length,
    first: si.elements.some((e) => e.name === 'Item 1'),
    middle: si.elements.some((e) => e.name === 'Item 100'),
    frame: si.elements.some((e) => e.name === 'Frame one'),
  });
  win.destroy();

  // Text that only shows the pointing hand never takes the place of a link.
  win = await open('pointer-flood.html');
  const pf = await buildDigest(win.webContents);
  out('POINTERFLOOD', {
    count: pf.elements.length,
    links: pf.elements.filter((e) => e.role === 'link').length,
    tiles: pf.elements.filter((e) => /^tile /.test(e.name)).length,
    hidden: pf.elements.filter((e) => !e.visible).length,
  });
  win.destroy();

  // The hand on the body, and on a label whose own control is listed: neither is a second control.
  for (const [label, file] of [['POINTERBODY', 'pointer-body.html'], ['POINTERLABEL', 'pointer-label.html']]) {
    win = await open(file);
    const pg = await buildDigest(win.webContents);
    out(label, pg.elements.filter((e) => e.role === 'clickable').map((e) => e.name));
    win.destroy();
  }

  // A fixed banner last in the body and another origin's frame of 60 links: the banner stays when the frame's are added.
  win = await open('frame-cut.html');
  await sleep(800);
  const fc = await buildDigest(win.webContents);
  out('FRAMECUT', {
    count: fc.elements.length,
    banner: ['Accept all', 'Reject all', 'Cookie settings'].filter((n) => fc.elements.some((e) => e.name === n)),
    frameLinks: fc.elements.filter((e) => e.frame && /^Frame link /.test(e.name)).length,
    leaked: fc.elements.some((e) => 'keep' in e),
  });
  win.destroy();

  // The same merge when a goal names a link far down the page, and when a closed section sits nearest the screen.
  win = await open('frame-pin.html');
  await sleep(800);
  const fp = await buildDigest(win.webContents, undefined, 'Open "Story 290" and read it');
  out('FRAMEPIN', { count: fp.elements.length, pinned: fp.elements.some((e) => e.name === 'Story 290'), frameLinks: fp.elements.filter((e) => e.frame).length });
  const fg2 = await buildDigest(win.webContents, undefined, 'Open "Story 195" and read it');
  out('FRAMEGOAL', { count: fg2.elements.length, named: fg2.elements.some((e) => e.name === 'Story 195'), frameLinks: fg2.elements.filter((e) => e.frame).length });
  win.destroy();
  win = await open('frame-opener.html');
  await sleep(800);
  const fo = await buildDigest(win.webContents, undefined, 'Go to the Careers page');
  out('FRAMEOPENER', { count: fo.elements.length, careers: fo.elements.some((e) => e.name === 'Careers'), opener: fo.elements.some((e) => e.role === 'button' && e.name === 'Company'), frameLinks: fo.elements.filter((e) => e.frame).length });
  win.destroy();
  win = await open('crowd-undrawn.html');
  const cu = await buildDigest(win.webContents);
  out('CROWD', { count: cu.elements.length, stories: cu.elements.filter((e) => /^Story /.test(e.name)).length, ghosts: cu.elements.filter((e) => /^Ghost /.test(e.name)).length });
  win.destroy();
  // A page of fewer than 200 controls and a frame of 60: the link the goal names keeps its place, scrolled down.
  win = await open('frame-small.html');
  await sleep(800);
  await win.webContents.executeJavaScript('window.scrollTo(0, 3000); true');
  await sleep(150);
  const fs1 = await buildDigest(win.webContents, undefined, 'Open "Story 5" and read it');
  out('FRAMESMALL', { count: fs1.elements.length, named: fs1.elements.some((e) => e.name === 'Story 5'), banner: fs1.elements.filter((e) => /all$/.test(e.name)).length, frameLinks: fs1.elements.filter((e) => e.frame).length });
  win.destroy();
  // Two links of one name, one far from the screen but in the window, and a frame: both stay.
  win = await open('frame-more.html');
  await sleep(800);
  await win.webContents.executeJavaScript('window.scrollTo(0, document.body.scrollHeight); true');
  await sleep(150);
  const fm = await buildDigest(win.webContents, undefined, 'click More details');
  out('FRAMEMORE', { more: fm.elements.filter((e) => e.name === 'More details').length, frameLinks: fm.elements.filter((e) => e.frame).length });
  win.destroy();
  // A drawn sticky sidebar of 120 links beside the page, in both orders: everything on screen is listed.
  for (const [label, file] of [['SIDEBARFIRST', 'sidebar-first.html'], ['SIDEBARLAST', 'sidebar-last.html']]) {
    win = await open(file);
    const sb = await buildDigest(win.webContents);
    out(label, { count: sb.elements.length, side: sb.elements.filter((e) => /^Side /.test(e.name)).length, stories: sb.elements.filter((e) => /^Story /.test(e.name)).length });
    win.destroy();
  }
  // Controls under zero-size wrappers that clip nothing of them.
  win = await open('clip-cases.html');
  const cc = await buildDigest(win.webContents);
  out('CLIPCASES', ['Banner A', 'Banner B', 'Banner C'].filter((n) => cc.elements.some((e) => e.name === n)));
  win.destroy();

  win = await open('crowd-drawn.html');
  const cd = await buildDigest(win.webContents);
  out('CROWDDRAWN', { count: cd.elements.length, stories: cd.elements.filter((e) => /^Story /.test(e.name)).length, layer: cd.elements.filter((e) => /^Layer /.test(e.name)).length, far: cd.elements.filter((e) => /^Far /.test(e.name)).length });
  win.destroy();
  win = await open('card-links.html');
  const cl = await buildDigest(win.webContents);
  out('CARDLINKS', { count: cl.elements.length, cards: cl.elements.filter((e) => /^Card /.test(e.name)).length });
  win.destroy();
  win = await open('shadow-layer.html');
  const sl = await buildDigest(win.webContents);
  out('SHADOWLAYER', { count: sl.elements.length, shadow: sl.elements.filter((e) => /^Shadow /.test(e.name)).length });
  win.destroy();
  win = await open('layer-floor.html');
  const lf = await buildDigest(win.webContents);
  out('LAYERFLOOR', { count: lf.elements.length, layer: lf.elements.filter((e) => /^Layer /.test(e.name)).length, stories: lf.elements.filter((e) => /^Story /.test(e.name)).length });
  win.destroy();
  win = await open('slotted-banner.html');
  const sb2 = await buildDigest(win.webContents);
  out('SLOTTEDBANNER', { count: sb2.elements.length, slotted: sb2.elements.filter((e) => e.role === 'button').length });
  win.destroy();
  win = await open('covered-banner.html');
  const cb = await buildDigest(win.webContents);
  out('COVEREDBANNER', { count: cb.elements.length, banner: cb.elements.filter((e) => /^Banner /.test(e.name)).map((e) => e.name) });
  win.destroy();
  win = await open('frame-hidden.html');
  await sleep(800);
  const fh = await buildDigest(win.webContents);
  out('FRAMEHIDDEN', {
    count: fh.elements.length,
    hidden: fh.elements.filter((e) => /^Menu link /.test(e.name)).length,
    stories: fh.elements.filter((e) => /^Story /.test(e.name)).length,
    frameLinks: fh.elements.filter((e) => e.frame).length,
  });
  win.destroy();

  // A sticky nav of 90 drawn links: all listed at the top of the page and further down.
  win = await open('sticky-nav.html');
  for (const where of ['TOP', 'DOWN']) {
    if (where === 'DOWN') await win.webContents.executeJavaScript('window.scrollTo(0, 3000); true');
    await sleep(100);
    const sn = await buildDigest(win.webContents);
    out('STICKYNAV_' + where, { count: sn.elements.length, nav: sn.elements.filter((e) => /^Nav \d+$/.test(e.name)).length });
  }
  win.destroy();

  // A long page under a fixed header, scrolled to its footer: the 200-element window follows the scroll.
  win = await open('footer-window.html');
  await win.webContents.executeJavaScript('window.scrollTo(0, document.body.scrollHeight); true');
  await sleep(100);
  const fw = await buildDigest(win.webContents);
  out('FOOTERWINDOW', {
    count: fw.elements.length,
    footer: fw.elements.filter((e) => ['Help', 'Company', 'Services', 'Abonnement'].includes(e.name)).map((e) => `${e.role} ${e.name}`),
    lastStory: fw.elements.some((e) => e.name === 'Story number 400'),
    firstStory: fw.elements.some((e) => e.name === 'Story number 1'),
    header: fw.elements.some((e) => e.name === 'Home'),
    sticky: fw.elements.some((e) => e.name === 'Latest'),
    hiddenLinks: fw.elements.filter((e) => /^(help|company) link/.test(e.name)).length,
    stories: fw.elements.filter((e) => /^Story number /.test(e.name)).length,
  });
  // The same scroll with a goal that names a control above the window: it is pinned, and the visible footer controls
  // (the window's own start) keep their places while the hidden links make the room.
  const fg = await buildDigest(win.webContents, undefined, 'Open "Story number 1" and then the Company menu');
  out('FOOTERGOAL', {
    count: fg.elements.length,
    firstStory: fg.elements.some((e) => e.name === 'Story number 1'),
    footer: fg.elements.filter((e) => ['Help', 'Company', 'Services', 'Abonnement'].includes(e.name)).map((e) => `${e.role} ${e.name}`),
    lastStory: fg.elements.some((e) => e.name === 'Story number 400'),
    header: fg.elements.some((e) => e.name === 'Home'),
    sticky: fg.elements.some((e) => e.name === 'Latest'),
  });
  win.destroy();

  // A goal-named control inside a closed section, on a page whose window is full of drawn links: it is listed together
  // with the control that opens its section, at the top of the page and at the bottom.
  win = await open('pin-opener.html');
  for (const where of ['TOP', 'BOTTOM']) {
    if (where === 'BOTTOM') await win.webContents.executeJavaScript('window.scrollTo(0, document.body.scrollHeight); true');
    await sleep(100);
    const pd = await buildDigest(win.webContents, undefined, 'Go to the Careers page');
    out('PINOPENER_' + where, {
      count: pd.elements.length,
      careers: pd.elements.some((e) => e.name === 'Careers'),
      opener: pd.elements.some((e) => e.role === 'summary' && e.name === 'D'),
    });
  }
  win.destroy();

  // Links whose label leaves out the words on screen.
  win = await open('lang-links.html');
  out('LANGLINKS', (await buildDigest(win.webContents)).elements.map((e) => e.name));
  win.destroy();

  // The end of a page.
  win = await open('short.html');
  await buildDigest(win.webContents);
  out('SCROLLEND', await attempt(() => executeAction(win.webContents, { type: 'scroll', value: 'down' })));
  win.destroy();
  app.exit(0);
}

main().catch((err) => {
  console.error('probe failed:', err);
  app.exit(1);
});
