// Checks whether the acting loop's digest lists a page's clickable text (a footer column heading, a menu label with a
// script click handler and no role), and what marks it as clickable. Loads each page in the acting loop's own hidden
// window, finds the control by its label as the hidden-content crawl did, and reports its tag, role, tabindex, cursor
// (and its parent's), onclick, React onClick, Chrome's own isClickable (DOMSnapshot) and listeners (DOMDebugger), and
// whether the digest lists it. Windows are never shown: show/focus are stubbed out.
//
//   electron tools/clickable-check.mjs <url>|<label>|<goal> [...]
//
// Exits non-zero when no page could be checked: nothing checked proves nothing.
import { app, BrowserWindow } from 'electron';
import { exitWith, importDist } from './dist-module.mjs';

const { buildDigest, openActuationWindow } = await importDist('actuate.js').catch(exitWith);
const { INTERACTIVE_SELECTOR } = await importDist('digest-script.js').catch(exitWith);

for (const name of ['show', 'showInactive', 'focus', 'moveTop']) BrowserWindow.prototype[name] = () => {};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const withTimeout = (p, ms, what) => Promise.race([p, sleep(ms).then(() => { throw new Error(`${what} timed out after ${ms}ms`); })]);

// The crawl's way of finding a closed thing's control (tools/act-bench/hidden.mjs), then the element whose own label is
// the crawl's label; marked data-cc-target.
const findScript = (label) => `(() => {
  const clean = (s) => (s || '').replace(/\\s+/g, ' ').trim();
  const name = (el) => clean(el.getAttribute('aria-label') || el.innerText || el.getAttribute('title') || '').slice(0, 80);
  const cands = [
    ...[...document.querySelectorAll('details:not([open])')].map((d) => d.querySelector(':scope > summary')).filter(Boolean),
    ...document.querySelectorAll('[aria-expanded="false"][aria-controls]'),
    ...document.querySelectorAll('[role="tab"][aria-selected="false"][aria-controls]'),
  ];
  const shown = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const same = (e) => name(e).toLowerCase() === ${JSON.stringify(label.toLowerCase())};
  let el = cands.find((c) => same(c) && shown(c)) || cands.find(same);
  let how = 'crawl';
  if (!el) {
    how = 'text';
    const all = [...document.querySelectorAll('body *')].filter(same);
    el = all.filter(shown).pop() || all.pop();
  }
  if (!el) return JSON.stringify({ found: false });
  el.setAttribute('data-cc-target', '1');
  const cs = getComputedStyle(el);
  const pcs = el.parentElement ? getComputedStyle(el.parentElement) : null;
  const reactKey = Object.keys(el).find((k) => k.startsWith('__reactProps$'));
  const r = el.getBoundingClientRect();
  const chain = [];
  for (let n = el; n && n !== document.body && chain.length < 6; n = n.parentElement) {
    chain.push(n.tagName.toLowerCase() + (n.getAttribute('role') ? '[role=' + n.getAttribute('role') + ']' : '') + ' cursor=' + getComputedStyle(n).cursor + (n.hasAttribute('tabindex') ? ' tabindex=' + n.getAttribute('tabindex') : ''));
  }
  // Where the control sits among the page's interactive elements, and where the digest's 200-element window would start
  // with the control scrolled into view (the first one whose bottom is below the top of the screen).
  const inter = [...document.querySelectorAll(${JSON.stringify(INTERACTIVE_SELECTOR)})];
  const at = inter.indexOf(el.closest(${JSON.stringify(INTERACTIVE_SELECTOR)}) || el);
  const startAt = () => {
    const i = inter.findIndex((e) => e.getBoundingClientRect().bottom > 0);
    const f = inter[i];
    if (!f) return null;
    const fr = f.getBoundingClientRect();
    return { i, what: f.tagName.toLowerCase() + ' ' + clean(f.textContent).slice(0, 40), rect: [Math.round(fr.top), Math.round(fr.bottom), Math.round(fr.width)], vis: getComputedStyle(f).visibility };
  };
  el.scrollIntoView({ block: 'center' });
  const startScrolled = startAt();
  scrollTo(0, 0);
  return JSON.stringify({ found: true, how, interactive: inter.length, at, startScrolled, tag: el.tagName.toLowerCase(), role: el.getAttribute('role'), tabindex: el.getAttribute('tabindex'),
    cursor: cs.cursor, parentCursor: pcs && pcs.cursor, onclick: el.hasAttribute('onclick'), onclickProp: typeof el.onclick === 'function',
    reactOnClick: !!(reactKey && el[reactKey] && el[reactKey].onClick), ariaExpanded: el.getAttribute('aria-expanded'),
    box: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)], outer: el.outerHTML.slice(0, 300), chain });
})()`;

async function cdpFacts(wc) {
  const dbg = wc.debugger;
  let attached = false;
  try {
    if (!dbg.isAttached()) { dbg.attach('1.3'); attached = true; }
    const { result } = await dbg.sendCommand('Runtime.evaluate', { expression: 'document.querySelector("[data-cc-target]")' });
    const { listeners } = await dbg.sendCommand('DOMDebugger.getEventListeners', { objectId: result.objectId, depth: 0 });
    const { node } = await dbg.sendCommand('DOM.describeNode', { objectId: result.objectId });
    const snap = await dbg.sendCommand('DOMSnapshot.captureSnapshot', { computedStyles: [] });
    const doc = snap.documents[0];
    const idx = doc.nodes.backendNodeId.indexOf(node.backendNodeId);
    const isClickable = idx >= 0 && doc.nodes.isClickable.index.includes(idx);
    return { listeners: listeners.map((l) => l.type), isClickable };
  } catch (err) {
    return { cdpError: String(err && err.message ? err.message : err) };
  } finally {
    if (attached) dbg.detach();
  }
}

async function check(url, label, goal, n) {
  const win = openActuationWindow(`clickable-${Date.now()}-${n}`);
  const out = { url, label };
  try {
    await withTimeout(win.loadURL(url).catch(() => {}), 30000, 'load');
    await sleep(3000);
    const wc = win.webContents;
    Object.assign(out, JSON.parse(await withTimeout(wc.mainFrame.executeJavaScript(findScript(label), false), 20000, 'find')));
    if (!out.found) return out;
    Object.assign(out, await cdpFacts(wc));
    // The digest at the top of the page, then with the control scrolled into view, as a model that scrolled to it would get.
    for (const where of ['top', 'scrolled']) {
      if (where === 'scrolled') {
        await wc.mainFrame.executeJavaScript('document.querySelector("[data-cc-target]").scrollIntoView({block:"center"})', false);
        await sleep(800);
        // Whether the page really moved: a consent layer can lock the page's scrolling.
        out.scroll = JSON.parse(await wc.mainFrame.executeJavaScript(`JSON.stringify({ scrollY: Math.round(scrollY), height: document.documentElement.scrollHeight, inner: innerHeight,
          top: Math.round(document.querySelector("[data-cc-target]").getBoundingClientRect().top),
          overflow: getComputedStyle(document.documentElement).overflow + '/' + getComputedStyle(document.body).overflow })`, false));
      }
      const digest = await withTimeout(buildDigest(wc, 60000, goal), 60000, 'digest');
      // The control's own ref, or its interactive holder's (a summary around the span that carries the text).
      const ref = await wc.mainFrame.executeJavaScript(`(() => { const t = document.querySelector("[data-cc-target]"); const h = t.closest(${JSON.stringify(INTERACTIVE_SELECTOR)}) || t; return h.getAttribute("data-sb-ref") || t.getAttribute("data-sb-ref"); })()`, false);
      const listed = digest.elements.find((e) => e.ref === ref);
      out[where] = { elements: digest.elements.length, clickables: digest.elements.filter((e) => e.role === 'clickable').map((e) => e.name.slice(0, 40)),
        listed: listed ? `${listed.role} "${listed.name}"` : null,
        shown: digest.elements.filter((e) => e.visible).length,
        ends: [...digest.elements.slice(0, 3), ...digest.elements.slice(-3)].map((e) => `${e.ref} ${e.role} ${e.visible ? '' : '(hidden) '}${(e.name || '').slice(0, 30)}`),
        byName: digest.elements.filter((e) => e.name && e.name.trim().toLowerCase() === label.toLowerCase()).map((e) => `${e.ref} ${e.role}`) };
    }
  } catch (err) {
    out.error = String(err && err.message ? err.message : err).slice(0, 200);
  } finally {
    win.destroy();
  }
  return out;
}

async function main() {
  await app.whenReady();
  app.on('window-all-closed', () => {});
  let checked = 0;
  for (const [n, spec] of process.argv.slice(2).filter((a) => a.includes('|')).entries()) {
    const [url, label, goal] = spec.split('|');
    const r = await check(url, label, goal, n);
    if (r.found && !r.error) checked += 1;
    console.log('RESULT ' + JSON.stringify(r));
  }
  console.log(`checked ${checked}`);
  app.exit(checked ? 0 : 1);
}
main();
