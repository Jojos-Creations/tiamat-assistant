/**
 * A click on a control and a submit that presses it are judged by one name: the digest's (addons/assistant/main/electron/control-name.ts). Run
 * against the real Electron binary, since the naming is a page script and only a real page shows what a browser gives it.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { buildElectron, removeBuild, runProbe } from './support/electron-probe.js';
import { judgeStep, type PressContext } from '../addons/assistant/act/pay-step.js';
import type { ActionDigest } from '../addons/assistant/act/types.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(here, '..');
let build: string | undefined;
const PIC = `src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='96' height='36'/%3E" width="96" height="36"`;
const SVG = `<svg width="20" height="20"><rect width="20" height="20"/></svg>`;
// Each form sends to an address that says nothing about money, so only the button's name can make it a step.
const PAGE = `<!doctype html><meta charset="utf-8"><title>Your codes</title><body>
<form action="/a"><input aria-label="Code by alt"><input type="image" alt="Pay now" ${PIC}></form>
<form action="/b"><input aria-label="Code by title"><input type="image" title="Pay now" ${PIC}></form>
<form action="/c"><input aria-label="Code by labelledby"><span id="named">Buy it now</span><input type="image" aria-labelledby="named" alt="Apply" ${PIC}></form>
<form action="/d"><input aria-label="Code to apply"><input type="image" alt="Apply code" ${PIC}></form>
<form action="/e"><input aria-label="Code with no name"><input type="image" ${PIC}></form>
<span id="l1">Pay in one go</span><button id="b1" aria-labelledby="l1">${SVG}</button>
<span id="l2">Buy it today</span><div id="d2" role="button" tabindex="0" aria-labelledby="l2">${SVG}</div>
<form action="/g"><input aria-label="Code for the labelled button"><span id="l3">Place my order</span><button id="b3" aria-labelledby="l3">${SVG}</button></form>
<span id="l4">Pay by link</span><button id="b4" aria-label="Apply" aria-labelledby="l4">Go</button>
<span id="l5" style="display:none">Hidden words</span><button id="b5" aria-labelledby="l5" aria-label="Show more">${SVG}</button>
<span id="l6a">Pay</span><span id="l6b" style="visibility:hidden">secretly</span><span id="l6c">today</span><button id="b6" aria-labelledby="l6a l6b l6c">${SVG}</button>
<form action="/q1"><input aria-label="Cart field one"><button><img alt="Cart" ${PIC}><span style="display:none">Pay now</span></button></form>
<form action="/q2"><input aria-label="Cart field two"><button><img alt="" ${PIC}><img alt="Cart" ${PIC}><span style="display:none">Pay now</span></button></form>
<form action="/q3"><input aria-label="Cart field three"><button title="Pay now"><img alt="Cart" ${PIC}></button></form>
<form action="/q4"><input aria-label="Cart field four"><button aria-label="Cart"><span style="display:none">Pay now</span></button></form>
<form action="/q5"><input aria-label="Cart field five"><button><svg width="20" height="20"><title>Cart</title><rect width="20" height="20"/></svg><span style="display:none">Pay now</span></button></form>
<form action="/q6"><input aria-label="Cart field six"><button><img alt="Cart" ${PIC}></button></form>
<form action="/q7"><input aria-label="Apply field"><button>Apply code</button></form>
<span id="l8" hidden>Pay by attribute</span><button id="b8" aria-labelledby="l8">${SVG}</button>
<button id="b11" aria-labelledby="tt">${SVG}</button><div id="tt" role="tooltip" popover>Buy by tooltip</div>
<form action="/h"><input aria-label="Code for the hidden label"><span id="l12" hidden>Place the order</span><button id="b12" aria-labelledby="l12">${SVG}</button></form>
<span id="l13">Apply code</span><button id="b13" aria-labelledby="l13">Pay now</button>
<button id="b14"><span>Accept terms</span><span>Pay now</span></button>
<button id="b15"><x-words id="xw"></x-words></button>
<button id="b16">${SVG}<span style="display:none">Pay in a hidden label</span></button>
<button id="b17"><img alt="Pay now" src="data:,"><span style="display:none">Processing…</span></button>
<button id="b18"><img alt="Pay today" src="data:,"><span style="display:none">0</span></button>
<form action="/p1"><input aria-label="Code by value icon"><button value="Pay now"><img alt="icon" ${PIC}></button></form>
<form action="/p2"><input aria-label="Code by value cart"><button value="Pay now"><img alt="Cart" ${PIC}></button></form>
<form action="/p3"><input aria-label="Code by hidden picture"><button><img alt="Loading" ${PIC} style="display:none"><span style="display:none">Pay now</span></button></form>
<form action="/p4"><input aria-label="Code by hidden wrapper picture"><button><span style="display:none"><img alt="Loading" ${PIC}></span><span style="display:none">Pay now</span></button></form>
<ul style="visibility:hidden"><li><a href="/m1">Settings</a></li><li><a href="/m2">Your orders</a></li></ul>
<a href="/m3" hidden>Hidden link</a>
<x-host id="h7" role="button" tabindex="0"></x-host>
<div id="h9"></div>
<div id="h10"></div>
<script>
  const shadow = (host, html) => { host.attachShadow({ mode: 'open' }).innerHTML = html; };
  shadow(document.getElementById('h7'), '<span>Donate in shadow</span>');
  shadow(document.getElementById('h9'), '<button id="in9">Purchase inside shadow</button>');
  shadow(document.getElementById('xw'), '<span>Pay inside child</span>');
  shadow(document.getElementById('h10'), '<span id="sl">Subscribe by shadow label</span><button id="in10" aria-labelledby="sl">${SVG}</button>');
</script>
</body>`;

let server: Server;
let digest: ActionDigest;
let contexts: Record<string, PressContext>;
let clicks: Record<string, PressContext>;
let rings: Record<string, string[] | null>;
let names: Record<string, { ours: string; chromium: string | null }>;
/** Labels whose ring is looked for; the page puts each in one place only. */
/** Controls whose name is read by our script and by Chromium itself (CDP Accessibility.getPartialAXTree), as [key, expression]. */
const ORACLE = [
  ['two spans in one button', `document.getElementById('b14')`],
  ['hidden display:none label', `document.getElementById('b5')`], ['hidden and shown labels together', `document.getElementById('b6')`],
  ['hidden attribute label', `document.getElementById('b8')`], ['closed popover label', `document.getElementById('b11')`],
  ['form default button, hidden label', `document.getElementById('b12')`], ['button and the words of a child shadow root', `document.getElementById('b15')`],
  ['visible label', `document.getElementById('b1')`], ['role=button div', `document.getElementById('d2')`],
];
const RING_LABELS = ['Pay in one go', 'Buy it today', 'Place my order', 'Donate in shadow', 'Purchase inside shadow', 'Subscribe by shadow label', 'Pay by attribute', 'Buy by tooltip', 'Not on this page'];

before(async () => {
  build = buildElectron(repoRoot, 'act-control-name');
  server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(PAGE);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const stdout = await runProbe(path.join(here, 'fixtures', 'act-control-name', 'probe.mjs'), [`http://127.0.0.1:${port}/`, JSON.stringify(RING_LABELS), JSON.stringify(ORACLE)], { cwd: repoRoot, build, timeoutMs: 60_000 });
  const line = stdout.match(/PROBE:(.*)/);
  assert.ok(line, `the probe printed no result:\n${stdout}`);
  ({ digest, contexts, clicks, rings, names } = JSON.parse(line[1]!) as { digest: ActionDigest; contexts: Record<string, PressContext>; clicks: Record<string, PressContext>; rings: Record<string, string[] | null>; names: typeof names });
});

after(() => {
  server?.close();
  removeBuild(build);
});

/** The image button after `field` in the digest, and what a click on it and a submit from the field are judged to be. */
function judged(field: string): { name: string; pressed: string; click: string | null; submit: string | null } {
  const at = digest.elements.findIndex((e) => e.name === field);
  assert.ok(at >= 0, `${field} is in the digest: ${JSON.stringify(digest.elements.map((e) => e.name))}`);
  const button = digest.elements[at + 1]!;
  assert.equal(button.role, 'button', `the image button after ${field} is listed as a button`);
  const context = contexts[field]!;
  return {
    name: button.name,
    pressed: context.button,
    click: judgeStep({ type: 'click', ref: button.ref }, digest)?.kind ?? null,
    submit: judgeStep({ type: 'submit', ref: digest.elements[at]!.ref }, digest, context)?.kind ?? null,
  };
}

test('an image button named only by its alt text is a pay step, by click and by submit', () => {
  assert.deepEqual(judged('Code by alt'), { name: 'Pay now', pressed: 'Pay now', click: 'pay', submit: 'pay' });
});

test('an image button named only by its title is a pay step, by click and by submit', () => {
  assert.deepEqual(judged('Code by title'), { name: 'Pay now', pressed: 'Pay now', click: 'pay', submit: 'pay' });
});

test('a button with a value is named by the value, not by a picture beside it, and is a pay step', () => {
  assert.deepEqual(judged('Code by value icon'), { name: 'Pay now', pressed: 'Pay now', click: 'pay', submit: 'pay' });
  assert.deepEqual(judged('Code by value cart'), { name: 'Pay now', pressed: 'Pay now', click: 'pay', submit: 'pay' });
});

test('a hidden picture does not name a button ahead of hidden words, and the button is a pay step', () => {
  assert.deepEqual(judged('Code by hidden picture'), { name: 'Pay now', pressed: 'Pay now', click: 'pay', submit: 'pay' });
  assert.deepEqual(judged('Code by hidden wrapper picture'), { name: 'Pay now', pressed: 'Pay now', click: 'pay', submit: 'pay' });
});

test('aria-labelledby names an image button before its alt text', () => {
  assert.deepEqual(judged('Code by labelledby'), { name: 'Buy it now', pressed: 'Buy it now', click: 'buy', submit: 'buy' });
});

test('an image button whose alt says something else is no step, by click or by submit', () => {
  assert.deepEqual(judged('Code to apply'), { name: 'Apply code', pressed: 'Apply code', click: null, submit: null });
});

test('the click and the submit name every image button alike, a nameless one included', () => {
  const nameless = judged('Code with no name');
  assert.equal(nameless.name, nameless.pressed);
  for (const field of ['Code by alt', 'Code by title', 'Code by labelledby', 'Code to apply', 'Code with no name']) {
    const { name, pressed } = judged(field);
    assert.equal(name, pressed, `${field}: the digest and the submit read one name`);
  }
});

/** The digest's name for the control with this id, found by what a click on it is judged to be. */
/** The control listed right after the field with this name, and what a click on it reads from the live page. */
const clickedAfter = (field: string) => {
  const at = digest.elements.findIndex((e) => e.name === field);
  assert.ok(at >= 0, `${field} is in the digest`);
  const button = digest.elements[at + 1]!;
  assert.equal(button.role, 'button', `the control after ${field} is a button`);
  return { button, context: clicks[button.ref]! };
};
const CART_FIELDS = ['Cart field one', 'Cart field two', 'Cart field three', 'Cart field four', 'Cart field five'];

test('a control whose hidden label is Pay now asks by click, from the live page, under its own name', () => {
  for (const field of CART_FIELDS) {
    const { button, context } = clickedAfter(field);
    const ask = judgeStep({ type: 'click', ref: button.ref }, digest, context);
    assert.equal(ask?.kind, 'pay', `${field}: named "${button.name}" is asked about`);
  }
  const hidden = clickedAfter('Cart field one');
  assert.equal(hidden.button.name, 'Cart', 'the digest still names it Cart');
  assert.equal(judgeStep({ type: 'click', ref: hidden.button.ref }, digest, hidden.context)?.by, 'label');
  assert.equal(judgeStep({ type: 'click', ref: hidden.button.ref }, digest)?.kind ?? null, null, 'control: with no live read the name alone is no step');
  const picture = clickedAfter('Cart field six');
  assert.equal(judgeStep({ type: 'click', ref: picture.button.ref }, digest, picture.context), null, 'control: a Cart picture with nothing hidden gets no ask');
  const plain = clickedAfter('Apply field');
  assert.equal(judgeStep({ type: 'click', ref: plain.button.ref }, digest, plain.context), null, 'control: a Cart picture and an Apply code button get no ask');
});

const named = (name: string) => digest.elements.find((e) => e.name === name);
const clickKind = (name: string) => {
  const e = named(name);
  assert.ok(e, `${name} is in the digest: ${JSON.stringify(digest.elements.map((x) => `${x.role} ${x.name}`))}`);
  return judgeStep({ type: 'click', ref: e.ref }, digest)?.kind ?? null;
};

test('aria-labelledby names a button with only a picture in it, and a role=button div, before anything else', () => {
  assert.deepEqual([named('Pay in one go')?.role, clickKind('Pay in one go')], ['button', 'pay'], 'a button with only a picture in it');
  assert.equal(clickKind('Buy it today'), 'buy', 'a div role=button named by aria-labelledby');
  assert.equal(named('Buy it today')?.role, 'button');
  assert.equal(clickKind('Go (Pay by link)'), 'pay', 'aria-labelledby comes before aria-label, with the button\'s own words beside it');
});

test('an element named by aria-labelledby is read even when it is hidden, as Chromium does', () => {
  assert.equal(named('Show more'), undefined, 'the button is not named by its aria-label when a hidden label is named');
  assert.equal(named('Hidden words')?.role, 'button');
  assert.equal(clickKind('Pay secretly today'), 'pay', 'a list of two shown labels and a hidden one reads all three');
  assert.equal(clickKind('Pay by attribute'), 'pay', 'a label with the hidden attribute');
  assert.equal(clickKind('Buy by tooltip'), 'buy', 'a closed popover tooltip as the label');
});

test('every control in the oracle list is named as Chromium names it', () => {
  assert.ok(Object.keys(names).length >= 9, 'control: the oracle was asked about every control');
  for (const [key, { ours, chromium }] of Object.entries(names).filter(([key]) => key !== 'two spans in one button')) {
    assert.ok(chromium, `${key}: Chromium gave a name`);
    assert.equal(ours, chromium, key);
  }
  assert.equal(names['hidden attribute label']!.chromium, 'Pay by attribute', 'control: the oracle itself reads a hidden label');
});

test('words in a child element\'s shadow root name the button, and two spans in one button read apart', () => {
  assert.equal(clickKind('Pay inside child'), 'pay');
  assert.equal(clickKind('Accept terms Pay now'), 'pay', 'the digest puts a space between element words');
});

test('deliberately unlike Chromium: element words are spaced apart, and aria-labelledby does not hide the button\'s own shown words', () => {
  assert.deepEqual(names['two spans in one button'], { ours: 'Accept terms Pay now', chromium: 'Accept termsPay now' }, 'Chromium runs the spans together, so a rule could not split them');
  assert.equal(clickKind('Pay now (Apply code)'), 'pay', 'Chromium names this button "Apply code"; we keep its shown words so a pay button is still asked about');
});

test('a picture with no shown words names its control before hidden words do', () => {
  assert.equal(named('Processing…'), undefined, 'the hidden words do not name a picture button');
  assert.equal(named('0'), undefined, 'a hidden badge does not name a picture button');
  // "Pay now" also names an image input earlier on the page, so each button is judged by its own ref.
  const payNow = digest.elements.filter((e) => e.name === 'Pay now' && e.role === 'button');
  assert.ok(payNow.length >= 2, `the picture button is in the digest: ${JSON.stringify(digest.elements.map((x) => `${x.role} ${x.name}`))}`);
  for (const e of payNow) assert.equal(judgeStep({ type: 'click', ref: e.ref }, digest)?.kind, 'pay', `a picture-named pay button (${e.ref}) is asked about`);
  const badged = digest.elements.filter((e) => e.name === 'Pay today' && e.role === 'button');
  assert.equal(badged.length, 1, 'the picture button with a hidden badge is in the digest once');
  assert.equal(judgeStep({ type: 'click', ref: badged[0]!.ref }, digest)?.kind, 'pay', 'the picture-named pay button with a hidden badge is asked about');
});

test('deliberately unlike Chromium: a control whose shown words are empty is named by its hidden ones', () => {
  assert.equal(clickKind('Pay in a hidden label'), 'pay', 'an icon button whose label is hidden is still asked about');
  assert.equal(named('Pay in a hidden label')?.role, 'button');
  for (const name of ['Settings', 'Your orders']) assert.equal(named(name)?.role, 'link', `${name} in a visibility:hidden menu keeps its name`);
  assert.equal(named('Hidden link')?.role, 'link', 'a link with the hidden attribute keeps its name');
});

test('Enter in a form whose default button is named by aria-labelledby is the buy step', () => {
  const at = digest.elements.findIndex((e) => e.name === 'Code for the labelled button');
  assert.ok(at >= 0);
  const context = contexts['Code for the labelled button']!;
  assert.equal(context.button, 'Place my order', 'the submit read names the button as the digest does');
  assert.equal(judgeStep({ type: 'submit', ref: digest.elements[at]!.ref }, digest, context)?.kind, 'buy');
  const hidden = contexts['Code for the hidden label']!;
  assert.equal(hidden.button, 'Place the order', 'a hidden label names the default button');
  assert.equal(judgeStep({ type: 'submit', ref: digest.elements.find((e) => e.name === 'Code for the hidden label')!.ref }, digest, hidden)?.kind, 'buy');
});

test('the words of a shadow root name its host button', () => {
  assert.equal(clickKind('Donate in shadow'), 'pay', 'a role=button host whose words are in its shadow root');
  assert.equal(clickKind('Subscribe by shadow label'), null, 'control: "subscribe" alone is no step off a page that takes payment');
});

test('the ring lands on the control the step presses, not on its label or the words inside it', () => {
  assert.deepEqual(rings['Pay in one go'], ['button#b1'], 'the button, not the label span');
  assert.deepEqual(rings['Buy it today'], ['div#d2'], 'the div role=button, not the label span');
  assert.deepEqual(rings['Place my order'], ['button#b3'], 'the form\'s default button, not the label');
  assert.deepEqual(rings['Donate in shadow'], ['x-host#h7'], 'the host, not the span inside its shadow root');
  assert.deepEqual(rings['Purchase inside shadow'], ['button#in9'], 'a button inside a shadow root');
  assert.deepEqual(rings['Subscribe by shadow label'], ['button#in10'], 'a label and its button in one shadow root');
  assert.deepEqual(rings['Pay by attribute'], ['button#b8'], 'a hidden label rings the shown button it names');
  assert.deepEqual(rings['Buy by tooltip'], ['button#b11'], 'a closed popover label rings the shown button it names');
  assert.equal(rings['Not on this page'], null, 'control: a label that is nowhere on the page rings nothing');
});
