/**
 * The consent guard: the Assistant never accepts cookies for the person unless the person's setting allows it, and
 * then only when the banner offers no way to decline, with the site's data cleared at run end. Electron-free.
 */

import './hostFixture.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { startRun } from '../main/electron/act-service.js';
import type { RunDeps, RunProgress } from '../main/electron/act-run-types.js';
import { createConsentSetting } from '../main/electron/consent-setting.js';
import {
  isAcceptName,
  isRejectName,
  judgeConsentClick,
  judgeConsentLayerPress,
  judgeConsentSelect,
  mentionsConsent,
  needsConsentCheck,
  pickConsentContext,
  planConsentPress,
  type ConsentContext,
} from '../act/consent.js';
import { pressesEnter, withoutEnter } from '../act/enter.js';
import type { ActionDigest, AgentAction } from '../act/types.js';

const BANNER_TEXT = 'We use cookies to personalise content and ads and to analyse our traffic. We also share information with our partners.';
const withReject: ConsentContext = { text: BANNER_TEXT, controls: ['Accept all', 'Reject all', 'Cookie settings'] };
const settingsOnly: ConsentContext = { text: BANNER_TEXT, controls: ['Accept all', 'Manage preferences'] };
const acceptOnly: ConsentContext = { text: BANNER_TEXT, controls: ['Accept all'] };

test('accept-shaped names are recognised; decline, settings and unrelated names are not', () => {
  for (const name of ['Accept all', 'Accept', 'I agree', 'Agree and close', 'Allow all cookies', 'OK', 'Got it', 'Continue', 'Alle akzeptieren', 'Tout accepter', 'Aceptar', 'Accetta']) {
    assert.equal(isAcceptName(name), true, name);
  }
  for (const name of ['Reject all', 'Accept only necessary', 'Use necessary cookies only', 'Continue without accepting', 'Manage preferences', 'Cookie settings', 'Ablehnen', 'Tout refuser', 'Save my choices', 'Read more', 'Search', 'Add to cart', '']) {
    assert.equal(isAcceptName(name), false, name);
  }
  assert.equal(isRejectName('Only essential'), true);
  // A long label still answers yes, however long: no length cap hides an accept from the guard.
  const long = 'I accept all cookies and agree to the processing of my personal data for advertising, analytics, personalised content and measurement by our partners';
  assert.ok(long.length > 120, `the label must outrun any plausible cap, got ${long.length}`);
  assert.equal(isAcceptName(long), true);
  assert.equal(needsConsentCheck(long), true);
  assert.equal(needsConsentCheck(undefined), false);
});

test('a banner is about consent when it says cookies/consent, or two different privacy words; a sign-in notice is not', () => {
  assert.equal(mentionsConsent(BANNER_TEXT), true);
  assert.equal(mentionsConsent('Wir verwenden Cookies'), true);
  assert.equal(mentionsConsent('We and our partners process personal data for advertising'), true);
  assert.equal(mentionsConsent('By continuing you agree to our Terms of Service and Privacy Policy.'), false);
  assert.equal(mentionsConsent('Your order is ready.'), false);
});

test('an accept is refused and pointed at the banner\'s own decline control when it has one', () => {
  const v = judgeConsentClick('Accept all', withReject, false);
  assert.equal(v.kind, 'refuse');
  assert.match(v.kind === 'refuse' ? v.reason : '', /decline control instead \("Reject all"\)/);
  // The setting does not change this: a reject exists, so accepting is never needed.
  assert.equal(judgeConsentClick('Accept all', withReject, true).kind, 'refuse');
});

test('with no reject but a settings control, the model is sent into the choices to decline there', () => {
  const v = judgeConsentClick('Accept all', settingsOnly, true);
  assert.equal(v.kind, 'refuse');
  assert.match(v.kind === 'refuse' ? v.reason : '', /Open the banner's choices \("Manage preferences"\)/);
});

test('with no way to decline: refused and handed to the person when the setting is off, accepted-and-cleared when on', () => {
  const off = judgeConsentClick('Accept all', acceptOnly, false);
  assert.equal(off.kind, 'refuse');
  assert.match(off.kind === 'refuse' ? off.reason : '', /no way to decline.*answer stuck and say the site asks the person to decide about cookies/);
  const on = judgeConsentClick('Accept all', acceptOnly, true);
  assert.equal(on.kind, 'accept-and-clear');
});

test('clicks the guard leaves alone: a reject, an OK in a dialog not about consent, an accept outside any layer', () => {
  assert.equal(judgeConsentClick('Reject all', withReject, false).kind, 'allow');
  assert.equal(judgeConsentClick('OK', { text: 'Your changes were saved.', controls: ['OK'] }, false).kind, 'allow');
  assert.equal(judgeConsentClick('Continue', { text: 'Sign in. By continuing you agree to our Terms and Privacy Policy.', controls: ['Continue', 'Cancel'] }, false).kind, 'allow');
  assert.equal(judgeConsentClick('Accept all', null, false).kind, 'allow');
});

test('the layer judged is the nearest one about consent, not a bare wrapper round the buttons', () => {
  const wrapper: ConsentContext = { text: 'Accept all Reject all', controls: ['Accept all', 'Reject all'] };
  const banner: ConsentContext = { text: BANNER_TEXT + ' Accept all Reject all', controls: ['Accept all', 'Reject all', 'Settings'] };
  assert.equal(pickConsentContext([wrapper, banner]), banner);
  assert.equal(pickConsentContext([wrapper]), wrapper);
  assert.equal(pickConsentContext([]), null);
});

// --- the loop ---

const FAKE_WEBCONTENTS = {} as unknown as import('electron').WebContents;
const PAGE: ActionDigest = {
  url: 'https://news.example/article',
  title: 'An article under a cookie banner',
  excerpt: BANNER_TEXT,
  elements: [
    { ref: 'e1', role: 'button', name: 'Accept all', visible: true, enabled: true },
    { ref: 'e2', role: 'button', name: 'Reject all', visible: true, enabled: true },
  ],
};

interface Recorder {
  executed: AgentAction[];
  cleared: string[][];
  order: string[];
  progress: RunProgress[];
}

function consentRun(proposals: AgentAction[], context: () => Promise<ConsentContext | null>, settingOn: boolean, digest = PAGE) {
  const rec: Recorder = { executed: [], cleared: [], order: [], progress: [] };
  let i = 0;
  const deps: RunDeps = {
    openTarget: () => ({ webContents: FAKE_WEBCONTENTS, shared: false }),
    navigate: async () => {},
    buildDigest: async () => digest,
    proposeAction: async () => proposals[Math.min(i++, proposals.length - 1)]!,
    executeAction: async (_t, action) => {
      rec.executed.push(action);
    },
    destroy: () => void rec.order.push('destroy'),
    consentContext: async () => context(),
    acceptCookiesWhenNeeded: () => settingOn,
    clearSiteData: async (origins) => {
      rec.order.push('clear');
      rec.cleared.push(origins);
    },
  };
  const run = startRun('read the article', digest.url, (p) => rec.progress.push(p), deps);
  return { rec, run };
}

test('in the loop, a refused accept never reaches the page, the model is told why, and nothing is cleared', async () => {
  const { rec, run } = consentRun(
    [{ type: 'click', ref: 'e1' }, { type: 'click', ref: 'e2' }, { type: 'done', value: 'read it' }],
    async () => withReject,
    false,
  );
  assert.equal(await run, 'done');
  assert.deepEqual(rec.executed, [{ type: 'click', ref: 'e2' }], 'only the reject click reached the page');
  const refused = rec.progress.find((p) => p.rejected);
  assert.match(refused?.reason ?? '', /would accept cookies.*"Reject all"/);
  assert.deepEqual(rec.cleared, []);
});

test('with the setting on and no way to decline, the accept goes through, says so, and the site is cleared after the window closes', async () => {
  const page: ActionDigest = { ...PAGE, elements: [PAGE.elements[0]!] };
  const { rec, run } = consentRun([{ type: 'click', ref: 'e1' }, { type: 'done', value: 'read it' }], async () => acceptOnly, true, page);
  assert.equal(await run, 'done');
  assert.deepEqual(rec.executed, [{ type: 'click', ref: 'e1' }]);
  assert.match(rec.progress.find((p) => p.notice)?.notice ?? '', /accepted cookies because the banner offers no way to decline/);
  assert.deepEqual(rec.cleared, [['https://news.example']], 'only the site the run accepted on');
  assert.deepEqual(rec.order, ['destroy', 'clear']);
});

test('with the setting off and no way to decline, the accept is refused and the run can end stuck for the person', async () => {
  const page: ActionDigest = { ...PAGE, elements: [PAGE.elements[0]!] };
  const { rec, run } = consentRun([{ type: 'click', ref: 'e1' }, { type: 'stuck' }], async () => acceptOnly, false, page);
  assert.equal(await run, 'stuck');
  assert.deepEqual(rec.executed, []);
  assert.match(rec.progress.find((p) => p.rejected)?.reason ?? '', /answer stuck/);
  assert.deepEqual(rec.cleared, []);
});

test('an accept whose banner cannot be read is refused, not let through', async () => {
  const { rec, run } = consentRun([{ type: 'click', ref: 'e1' }, { type: 'done' }], async () => {
    throw new Error('the page did not answer');
  }, true);
  assert.equal(await run, 'done');
  assert.deepEqual(rec.executed, []);
  assert.match(rec.progress.find((p) => p.rejected)?.reason ?? '', /could not read what "Accept all" belongs to/);
});

test('an accept outside any banner (no layer) is the page\'s own and goes through without reading further', async () => {
  let reads = 0;
  const { rec, run } = consentRun([{ type: 'click', ref: 'e1' }, { type: 'done' }], async () => {
    reads += 1;
    return null;
  }, false);
  assert.equal(await run, 'done');
  assert.equal(reads, 1);
  assert.deepEqual(rec.executed, [{ type: 'click', ref: 'e1' }]);
});

test('the consent setting is off by default, persists, and is applied at startup and on every change', () => {
  const state = { saved: null as boolean | null, applied: [] as boolean[] };
  const store = { load: () => state.saved, save: (on: boolean) => void (state.saved = on), apply: (on: boolean) => void state.applied.push(on) };
  const setting = createConsentSetting(store);
  setting.hydrate();
  assert.deepEqual(state.applied, [false]);
  assert.equal(setting.get(), false);
  setting.set(true);
  assert.equal(state.saved, true);
  assert.equal(setting.get(), true);
  assert.deepEqual(state.applied, [false, true]);
  assert.throws(() => setting.set('yes'), /on or off/);
  createConsentSetting(store).hydrate();
  assert.deepEqual(state.applied, [false, true, true], 'the next launch applies what was saved');
});

test('a submit on an accept control is judged like a click, and refused the same way', async () => {
  const { rec, run } = consentRun(
    [{ type: 'submit', ref: 'e1' }, { type: 'click', ref: 'e2' }, { type: 'done', value: 'read it' }],
    async () => withReject,
    false,
  );
  assert.equal(await run, 'done');
  assert.deepEqual(rec.executed, [{ type: 'click', ref: 'e2' }], 'the submit never reached the page');
  assert.match(rec.progress.find((p) => p.rejected)?.reason ?? '', /would accept cookies/);
});

// Every action with a ref that can press a control is judged, not only click and submit.
for (const [label, press] of [
  ["a fill ending in a newline (Enter) on an accept control", { type: 'fill', ref: 'e1', value: '\n' }],
  ["a fill of text then a newline on an accept control", { type: 'fill', ref: 'e1', value: 'x\n' }],
  ["a fill of text then CRLF on an accept control", { type: 'fill', ref: 'e1', value: 'x\r\n' }],
  ["a fill of text then a bare carriage return on an accept control", { type: 'fill', ref: 'e1', value: 'x\r' }],
  ["a select on an accept control", { type: 'select', ref: 'e1', value: 'yes' }],
] as const) {
  test(`${label} is refused like a click, and never reaches the page`, async () => {
    const { rec, run } = consentRun([press, { type: 'click', ref: 'e2' }, { type: 'done', value: 'read it' }], async () => withReject, false);
    assert.equal(await run, 'done');
    assert.deepEqual(rec.executed, [{ type: 'click', ref: 'e2' }], 'only the reject click reached the page');
    assert.match(rec.progress.find((p) => p.rejected)?.reason ?? '', /would accept cookies/);
  });
}

test('a fill without a trailing newline presses nothing, so it is left alone and the banner is not even read', async () => {
  let reads = 0;
  const { rec, run } = consentRun([{ type: 'fill', ref: 'e1', value: 'x' }, { type: 'done' }], async () => {
    reads += 1;
    return withReject;
  }, false);
  assert.equal(await run, 'done');
  assert.equal(reads, 0);
  assert.deepEqual(rec.executed, [{ type: 'fill', ref: 'e1', value: 'x' }]);
});

test('the last-chance screenshot turn cannot accept by Enter or select either', async () => {
  for (const proposed of [{ type: 'fill', ref: 'e1', value: '\n' }, { type: 'select', ref: 'e1', value: 'yes' }] as const) {
    const executed: AgentAction[] = [];
    const progress: RunProgress[] = [];
    const deps: RunDeps = {
      openTarget: () => ({ webContents: FAKE_WEBCONTENTS, shared: false }),
      navigate: async () => {},
      buildDigest: async () => PAGE,
      proposeAction: async () => ({ type: 'stuck' }),
      executeAction: async (_t, action) => void executed.push(action),
      destroy: () => {},
      consentContext: async () => withReject,
      acceptCookiesWhenNeeded: () => true,
      checkScreenshotPermission: async () => true,
      captureAnnotatedScreenshot: async () => ({ base64: 'AAAA', labels: [{ label: 1, ref: 'e1' }] }),
      proposeActionWithScreenshot: async () => proposed,
    };
    assert.equal(await startRun('read the article', PAGE.url, (p) => progress.push(p), deps), 'stuck');
    assert.deepEqual(executed, [], JSON.stringify(proposed));
    assert.ok(progress.some((p) => /would accept cookies/.test(p.reason ?? p.error ?? '')), JSON.stringify(progress.map((p) => p.reason ?? p.error)));
  }
});

test('the last-chance screenshot turn cannot accept either', async () => {
  const executed: AgentAction[] = [];
  const progress: RunProgress[] = [];
  const deps: RunDeps = {
    openTarget: () => ({ webContents: FAKE_WEBCONTENTS, shared: false }),
    navigate: async () => {},
    buildDigest: async () => PAGE,
    proposeAction: async () => ({ type: 'stuck' }),
    executeAction: async (_t, action) => void executed.push(action),
    destroy: () => {},
    consentContext: async () => withReject,
    acceptCookiesWhenNeeded: () => true,
    checkScreenshotPermission: async () => true,
    captureAnnotatedScreenshot: async () => ({ base64: 'AAAA', labels: [{ label: 1, ref: 'e1' }] }),
    proposeActionWithScreenshot: async () => ({ type: 'click', ref: 'e1' }),
  };
  assert.equal(await startRun('read the article', PAGE.url, (p) => progress.push(p), deps), 'stuck');
  assert.deepEqual(executed, []);
  assert.ok(progress.some((p) => /would accept cookies/.test(p.reason ?? p.error ?? '')), JSON.stringify(progress.map((p) => p.reason ?? p.error)));
});

test('the app wires the guard in and starts with the setting off', () => {
  // liveDeps needs Electron: its accessor is exercised for real in test/act-consent-reader.test.ts. Here, the two
  // source lines that a run's behaviour with the setting off and no reader depends on.
  const source = readFileSync(join(import.meta.dirname, '../main/electron/act-live-deps.ts'), 'utf8');
  assert.match(source, /^\s*consentContext: actuate\.consentContextOf,$/m);
  assert.match(source, /^let acceptCookiesWhenNeeded = false;$/m);
});

// --- what an action presses, not the name of the ref it names ---

test('Enter is the one rule both the guard and the executor read: a trailing newline or carriage return', () => {
  for (const v of ['\n', 'x\n', 'x\r', 'x\r\n']) assert.equal(pressesEnter(v), true, JSON.stringify(v));
  for (const v of ['', 'x', ' ', 'a\nb', undefined]) assert.equal(pressesEnter(v), false, JSON.stringify(v));
  assert.equal(withoutEnter('a@b.c\r\n'), 'a@b.c');
  assert.equal(withoutEnter('a\nb\n'), 'a\nb');
});

test('the press plan: the control itself, a select\'s chosen value, or the banner\'s default; clicks elsewhere and plain fills press nothing', () => {
  const field = { name: 'Your email', role: 'textbox' };
  const dropdown = { name: 'Cookie preferences', role: 'combobox' };
  assert.deepEqual(planConsentPress({ type: 'click' }, { name: 'Accept all', role: 'button' }), { kind: 'control', name: 'Accept all' });
  assert.deepEqual(planConsentPress({ type: 'click' }, field), { kind: 'none' }, 'a click on a non-accept control presses only that control');
  assert.deepEqual(planConsentPress({ type: 'click' }, { name: 'Reject all', role: 'button' }), { kind: 'none' });
  assert.deepEqual(planConsentPress({ type: 'fill', value: 'x' }, field), { kind: 'none' });
  assert.deepEqual(planConsentPress({ type: 'fill', value: 'x\n' }, field), { kind: 'layer' });
  assert.deepEqual(planConsentPress({ type: 'submit' }, field), { kind: 'layer' });
  assert.deepEqual(planConsentPress({ type: 'fill', value: '\n' }, { name: 'Reject all', role: 'button' }), { kind: 'none' }, 'Enter on the banner\'s own Reject presses Reject');
  assert.deepEqual(planConsentPress({ type: 'fill', value: '\n' }, { name: 'Cookie settings', role: 'link' }), { kind: 'none' });
  assert.deepEqual(planConsentPress({ type: 'fill', value: '\n' }, { name: 'Reject all', role: 'textbox' }), { kind: 'layer' }, 'only a button or link presses itself');
  assert.deepEqual(planConsentPress({ type: 'submit' }, { name: 'Reject all', role: 'button' }), { kind: 'layer' }, 'a submit goes through the whole form');
  assert.deepEqual(planConsentPress({ type: 'select', value: 'Accept all' }, dropdown), { kind: 'control', name: 'Accept all' });
  assert.deepEqual(planConsentPress({ type: 'select', value: 'accept' }, dropdown), { kind: 'control', name: 'accept' });
  assert.deepEqual(planConsentPress({ type: 'select', value: 'Reject all' }, dropdown), { kind: 'none' });
  assert.deepEqual(planConsentPress({ type: 'select', value: 'Save my choices' }, dropdown), { kind: 'none' });
  assert.deepEqual(planConsentPress({ type: 'select', value: 'Deutsch' }, dropdown), { kind: 'layer' });
  assert.deepEqual(planConsentPress({ type: 'scroll', value: 'down' }, field), { kind: 'none' });
});

test('judged by the banner: with an accept control in a consent layer an Enter or select is taken for pressing it', () => {
  const verdict = judgeConsentLayerPress(withReject, false, 'pressing Enter here');
  assert.equal(verdict.kind, 'refuse');
  assert.match(verdict.kind === 'refuse' ? verdict.reason : '', /pressing Enter here, which presses "Accept all", would accept cookies.*"Reject all"/);
  assert.equal(judgeConsentLayerPress(acceptOnly, true, 'pressing Enter here').kind, 'accept-and-clear');
  assert.equal(judgeConsentLayerPress(null, false, 'x').kind, 'allow');
  assert.equal(judgeConsentLayerPress({ text: 'Search the site', controls: ['Go', 'OK'] }, false, 'x').kind, 'allow', 'a layer not about consent');
  assert.equal(judgeConsentLayerPress({ text: BANNER_TEXT, controls: ['Reject all', 'Cookie settings'] }, false, 'x').kind, 'allow', 'no accept control in it');
  // Judged as a click on the accept would be: a layer whose text is thin is still a consent layer when the control says cookies.
  assert.equal(judgeConsentLayerPress({ text: 'Your choice', controls: ['Accept all cookies', 'Reject all'] }, false, 'x').kind, 'refuse');
});

test('a dropdown choice that answers yes is refused and pointed at the dropdown\'s own decline, whatever the setting', () => {
  const noReject: ConsentContext = { text: BANNER_TEXT, controls: [] };
  const v = judgeConsentSelect('Accept all', noReject, true);
  assert.equal(v.kind, 'refuse');
  assert.match(v.kind === 'refuse' ? v.reason : '', /choosing "Accept all" here would accept cookies.*dropdown's own decline/);
  const withDecline = judgeConsentSelect('Accept all', withReject, true);
  assert.match(withDecline.kind === 'refuse' ? withDecline.reason : '', /\(or press the banner's "Reject all"\)/);
  assert.equal(judgeConsentSelect('Accept all', null, true).kind, 'allow');
  assert.equal(judgeConsentSelect('Accept all', { text: 'Your changes were saved.', controls: [] }, true).kind, 'allow', 'a layer not about consent');
  // An opaque choice is taken for an accept only when its consent layer also holds an accept control.
  assert.equal(judgeConsentSelect('Deutsch', noReject, false).kind, 'allow');
  assert.equal(judgeConsentSelect('Deutsch', withReject, false).kind, 'refuse');
});

const FORM_PAGE: ActionDigest = {
  ...PAGE,
  elements: [
    { ref: 'e1', role: 'button', name: 'Accept all', visible: true, enabled: true },
    { ref: 'e2', role: 'button', name: 'Reject all', visible: true, enabled: true },
    { ref: 'e3', role: 'checkbox', name: 'Marketing', visible: true, enabled: true },
    { ref: 'e4', role: 'textbox', name: 'Your email', visible: true, enabled: true },
    { ref: 'e5', role: 'combobox', name: 'Cookie preferences', visible: true, enabled: true },
  ],
};
const formRun = (proposal: AgentAction, context: () => Promise<ConsentContext | null>, settingOn = false) =>
  consentRun([proposal, { type: 'done', value: 'ok' }], context, settingOn, FORM_PAGE);

for (const [label, proposal] of [
  ['Enter in a checkbox of the consent form', { type: 'fill', ref: 'e3', value: '\n' }],
  ['Enter after typing in a text field of the consent form', { type: 'fill', ref: 'e4', value: 'a@b.c\n' }],
  ['Enter with a bare carriage return in a text field of the consent form', { type: 'fill', ref: 'e4', value: 'a@b.c\r' }],
  ['a submit through a checkbox of the consent form', { type: 'submit', ref: 'e3' }],
  ['a select of the option "Accept all" on a dropdown named "Cookie preferences"', { type: 'select', ref: 'e5', value: 'Accept all' }],
  ['a select of an opaque value in the consent layer, which holds an accept control', { type: 'select', ref: 'e5', value: 'opt-1' }],
] as const) {
  test(`${label} is refused as an accept attempt, and never reaches the page`, async () => {
    const { rec, run } = formRun(proposal, async () => withReject);
    assert.equal(await run, 'done');
    assert.deepEqual(rec.executed, [], 'nothing reached the page');
    assert.match(rec.progress.find((p) => p.rejected)?.reason ?? '', /would accept cookies.*"Reject all"/);
    assert.deepEqual(rec.cleared, []);
  });
}

test('the exceptions in a consent layer: a plain fill, a click on Reject, Enter on Reject, a select of a decline', async () => {
  for (const proposal of [
    { type: 'fill', ref: 'e4', value: 'a@b.c' },
    { type: 'click', ref: 'e2' },
    { type: 'fill', ref: 'e2', value: '\n' },
    { type: 'select', ref: 'e5', value: 'Reject all' },
    { type: 'select', ref: 'e5', value: 'Save my choices' },
  ] as const) {
    const { rec, run } = formRun(proposal, async () => withReject);
    assert.equal(await run, 'done');
    assert.deepEqual(rec.executed, [proposal], JSON.stringify(proposal));
    assert.deepEqual(rec.progress.filter((p) => p.rejected), [], JSON.stringify(proposal));
  }
});

test('a form elsewhere on the page is unaffected: no banner around it, or a layer not about consent', async () => {
  for (const context of [null, { text: 'Search the site. By continuing you agree to our Terms.', controls: ['Go', 'Continue'] }]) {
    const { rec, run } = formRun({ type: 'fill', ref: 'e4', value: 'harbour\n' }, async () => context);
    assert.equal(await run, 'done');
    assert.deepEqual(rec.executed, [{ type: 'fill', ref: 'e4', value: 'harbour\n' }]);
  }
});

test('with the setting on, an Enter in a banner that has no decline is an accept-and-clear; a select never is', async () => {
  const enter = formRun({ type: 'fill', ref: 'e4', value: 'a@b.c\n' }, async () => acceptOnly, true);
  assert.equal(await enter.run, 'done');
  assert.deepEqual(enter.rec.executed, [{ type: 'fill', ref: 'e4', value: 'a@b.c\n' }]);
  assert.deepEqual(enter.rec.cleared, [['https://news.example']]);
  const select = formRun({ type: 'select', ref: 'e5', value: 'Accept all' }, async () => acceptOnly, true);
  assert.equal(await select.run, 'done');
  assert.deepEqual(select.rec.executed, []);
  assert.deepEqual(select.rec.cleared, []);
});

test('an Enter whose banner cannot be read is refused, and a plain fill never reads it', async () => {
  const unreadable = async (): Promise<ConsentContext | null> => {
    throw new Error('the page did not answer');
  };
  const enter = formRun({ type: 'fill', ref: 'e4', value: 'a\n' }, unreadable);
  assert.equal(await enter.run, 'done');
  assert.deepEqual(enter.rec.executed, []);
  assert.match(enter.rec.progress.find((p) => p.rejected)?.reason ?? '', /could not read what "Your email" belongs to/);
  const plain = formRun({ type: 'fill', ref: 'e4', value: 'a' }, unreadable);
  assert.equal(await plain.run, 'done');
  assert.deepEqual(plain.rec.executed, [{ type: 'fill', ref: 'e4', value: 'a' }]);
});

test('the last-chance screenshot turn judges an Enter through another field too', async () => {
  const executed: AgentAction[] = [];
  const progress: RunProgress[] = [];
  const deps: RunDeps = {
    openTarget: () => ({ webContents: FAKE_WEBCONTENTS, shared: false }),
    navigate: async () => {},
    buildDigest: async () => FORM_PAGE,
    proposeAction: async () => ({ type: 'stuck' }),
    executeAction: async (_t, action) => void executed.push(action),
    destroy: () => {},
    consentContext: async () => withReject,
    acceptCookiesWhenNeeded: () => true,
    checkScreenshotPermission: async () => true,
    captureAnnotatedScreenshot: async () => ({ base64: 'AAAA', labels: [{ label: 1, ref: 'e4' }] }),
    proposeActionWithScreenshot: async () => ({ type: 'fill', ref: 'e4', value: 'a@b.c\n' }),
  };
  assert.equal(await startRun('read the article', PAGE.url, (p) => progress.push(p), deps), 'stuck');
  assert.deepEqual(executed, []);
  assert.ok(progress.some((p) => /would accept cookies/.test(p.reason ?? p.error ?? '')), JSON.stringify(progress.map((p) => p.reason ?? p.error)));
});
