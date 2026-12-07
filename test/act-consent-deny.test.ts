/**
 * The consent guard's second check: a press whose name does not answer yes still cannot be a yes inside a consent
 * layer. The verdict table is pure; the loop tests drive the real startRun, planConsentPress and judge, with only the
 * page reads faked (the real reader is test/act-consent-reader.test.ts).
 */
import './hostFixture.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startRun } from '../main/electron/act-service.js';
import type { RunDeps, RunProgress } from '../main/electron/act-run-types.js';
import { judgeUnrecognisedPress, isRecognisedDecline, type ConsentRead } from '../act/consent-deny.js';
import { newTraces, tracesSayYes } from '../act/consent-traces.js';
import { judgeSelectChoice, judgeSubmitPress } from '../act/consent-form.js';
import type { ActionDigest, AgentAction } from '../act/types.js';

const BANNER = 'We use cookies to personalise content and ads. We also share information with our partners.';
const layer = (controls: string[], extra: { named?: boolean; marker?: boolean; text?: string } = {}) => ({ text: extra.text ?? BANNER, controls, named: extra.named ?? false, marker: extra.marker ?? false });
const read = (labels: string[], over: Partial<ConsentRead> = {}): ConsentRead => ({ labels, structural: false, wayOut: false, layers: [layer(['Reject all', ...labels])], ...over });

test('masked and negated accepts are unknown, so refused', () => {
  for (const labels of [['dismiss cookie message', 'Got it!'], ['Close', '同意する'], ['Accept all, do not reject me'], ['Accept all and refuse nothing'], ['Ho capito!'], ['了解']]) {
    const v = judgeUnrecognisedPress(read(labels), false);
    assert.equal(v.kind, 'refuse', labels.join('/'));
    assert.match(v.kind === 'refuse' ? v.reason : '', /could not tell what .* does in this cookie banner/);
  }
});

test('recognised declines, closes, openers and structural controls are allowed', () => {
  for (const labels of [['Reject all'], ['Accept only necessary'], ['Save my choices'], ['Cookie settings'], ['Privacy policy'], ['Continue without accepting'], ['Nur notwendige akzeptieren']]) {
    assert.equal(judgeUnrecognisedPress(read(labels), false).kind, 'allow', labels.join('/'));
  }
  assert.equal(judgeUnrecognisedPress(read(['Close', '×'], { wayOut: true }), false).kind, 'allow');
  assert.equal(judgeUnrecognisedPress(read(['Analytics'], { structural: true }), false).kind, 'allow');
});

test('a press outside any consent layer is the page\'s own, however it is labelled', () => {
  const newsletter = { ...read(['Got it', 'Close']), layers: [layer(['Got it', 'Close'], { text: 'Take the tour of the new editor.' })] };
  assert.equal(judgeUnrecognisedPress(newsletter, false).kind, 'allow');
  assert.equal(judgeUnrecognisedPress({ ...newsletter, layers: [] }, false).kind, 'allow');
});

test('a layer named for consent or holding a banner\'s markup is judged although its words are in no list', () => {
  const kekse = { ...read(['Einverstanden']), layers: [layer(['Einverstanden'], { text: 'Hinweis', named: true })] };
  assert.equal(judgeUnrecognisedPress(kekse, false).kind, 'refuse');
  const marked = { ...read(['クッキーを許可']), layers: [layer(['クッキーを許可'], { text: 'お知らせ', marker: true })] };
  assert.equal(judgeUnrecognisedPress(marked, false).kind, 'refuse');
});

test('the setting: unknown with a decline in the layer is refused; with none, accepted-and-cleared only when on', () => {
  assert.equal(judgeUnrecognisedPress(read(['dismiss cookie message']), true).kind, 'refuse');
  const alone = { ...read(['dismiss cookie message']), layers: [layer(['dismiss cookie message'])] };
  assert.equal(judgeUnrecognisedPress(alone, true).kind, 'accept-and-clear');
  const off = judgeUnrecognisedPress(alone, false);
  assert.equal(off.kind, 'refuse');
  assert.match(off.kind === 'refuse' ? off.reason : '', /answer stuck/);
});

test('decline recognition: compounds are lifted, a leftover yes word is not', () => {
  assert.equal(isRecognisedDecline('Accept only necessary'), true);
  assert.equal(isRecognisedDecline('Accept all, do not reject me'), false);
  assert.equal(isRecognisedDecline('Reject all'), true);
  assert.equal(isRecognisedDecline(''), false);
});

test('stored consent: a yes is read, a decline is not, and only what the click changed counts', () => {
  assert.equal(tracesSayYes([{ name: 'cookieconsent_status', value: 'dismiss' }]), true);
  assert.equal(tracesSayYes([{ name: 'cookieconsent_status', value: 'deny' }]), false);
  assert.equal(tracesSayYes([{ name: 'OptanonConsent', value: 'groups%3DC0001%3A1%2CC0002%3A1' }]), true);
  assert.equal(tracesSayYes([{ name: 'OptanonConsent', value: 'groups%3DC0001%3A1%2CC0002%3A0' }]), false);
  assert.equal(tracesSayYes([{ name: 'consent', value: 'yes' }]), true);
  const held = [{ name: 'consent', value: 'yes' }];
  assert.deepEqual(newTraces(held, held), []);
  assert.deepEqual(newTraces([], held), held);
});

test('Enter or submit is judged by the form\'s default button: a masked one is unknown, a recognised one and a missing one are allowed', () => {
  const form = (submit: string[] | undefined, over: Partial<ConsentRead> = {}): ConsentRead => ({ ...read(['Your email']), submit, ...over });
  assert.equal(judgeSubmitPress(form(['Close', '同意する']), false).kind, 'refuse');
  assert.equal(judgeSubmitPress(form(['Save my choices']), false).kind, 'allow');
  assert.equal(judgeSubmitPress(form(['Close'], { submitWayOut: true }), false).kind, 'allow');
  assert.equal(judgeSubmitPress(form(undefined), false).kind, 'allow');
  assert.equal(judgeSubmitPress(form([]), false).kind, 'refuse', 'a default button with no label at all (an icon) cannot be read, so it is unknown');
  assert.equal(judgeSubmitPress({ ...form(['同意する']), layers: [] }, false).kind, 'allow');
  const alone = { ...form(['同意する']), layers: [layer(['同意する'])] };
  assert.equal(judgeSubmitPress(alone, true).kind, 'accept-and-clear');
});

test('a dropdown choice in a consent layer is allowed only as a decline or opener, whatever the setting', () => {
  assert.equal(judgeSelectChoice(read(['Cookie choice']), 'Reject all').kind, 'allow');
  assert.equal(judgeSelectChoice(read(['Cookie choice']), 'Cookie settings').kind, 'allow');
  assert.equal(judgeSelectChoice(read(['Cookie choice']), 'Passt schon').kind, 'refuse');
  assert.equal(judgeSelectChoice({ ...read(['Cookie choice']), layers: [] }, 'Passt schon').kind, 'allow');
});

// --- the loop ---

const FAKE = {} as unknown as import('electron').WebContents;
const PAGE: ActionDigest = {
  url: 'https://news.example/article',
  title: 'An article under a cookie banner',
  excerpt: BANNER,
  elements: [
    { ref: 'e1', role: 'button', name: 'dismiss cookie message', visible: true, enabled: true },
    { ref: 'e2', role: 'button', name: 'Reject all', visible: true, enabled: true },
  ],
};

function run(proposals: AgentAction[], readFor: (ref: string) => ConsentRead, opts: { setting?: boolean; traces?: (n: number) => { name: string; value: string }[] } = {}) {
  const executed: AgentAction[] = [];
  const progress: RunProgress[] = [];
  const cleared: string[][] = [];
  const reads: string[] = [];
  let i = 0;
  let t = 0;
  const deps: RunDeps = {
    openTarget: () => ({ webContents: FAKE, shared: false }),
    navigate: async () => {},
    buildDigest: async () => PAGE,
    proposeAction: async () => proposals[Math.min(i++, proposals.length - 1)]!,
    executeAction: async (_t, a) => void executed.push(a),
    destroy: () => {},
    consentContext: async () => null,
    consentPress: {
      read: async (_t, ref) => (reads.push(ref), readFor(ref)),
      traces: async () => opts.traces?.(t++) ?? [],
    },
    acceptCookiesWhenNeeded: () => opts.setting === true,
    clearSiteData: async (o) => void cleared.push(o),
  };
  return { executed, progress, cleared, reads, done: startRun('read the article', PAGE.url, (p) => progress.push(p), deps) };
}

test('a masked accept never reaches the page, is refused with the guard\'s own words, and the page was read', async () => {
  const r = run([{ type: 'click', ref: 'e1' }, { type: 'click', ref: 'e2' }, { type: 'done' }], (ref) => (ref === 'e1' ? read(['dismiss cookie message', 'Got it!']) : read(['Reject all'])));
  assert.equal(await r.done, 'done');
  assert.deepEqual(r.executed, [{ type: 'click', ref: 'e2' }]);
  assert.deepEqual(r.reads, ['e1', 'e2'], 'every click in the run was read, so a guard that is never reached cannot pass');
  assert.match(r.progress.find((p) => p.rejected)?.reason ?? '', /could not tell what "dismiss cookie message \/ Got it!" does/);
});

test('with the setting on and no decline in the layer, the masked accept goes through and the site is cleared after', async () => {
  const r = run([{ type: 'click', ref: 'e1' }, { type: 'done' }], () => ({ ...read(['dismiss cookie message']), layers: [layer(['dismiss cookie message'])] }), { setting: true });
  assert.equal(await r.done, 'done');
  assert.deepEqual(r.executed, [{ type: 'click', ref: 'e1' }]);
  assert.deepEqual(r.cleared, [['https://news.example']]);
});

test('a click let through that wrote a yes is cleared afterwards and the person is told', async () => {
  const r = run([{ type: 'click', ref: 'e2' }, { type: 'done' }], () => read(['Reject all']), {
    traces: (n) => (n === 0 ? [] : [{ name: 'cookieconsent_status', value: 'dismiss' }]),
  });
  assert.equal(await r.done, 'done');
  assert.deepEqual(r.cleared, [['https://news.example']]);
  assert.match(r.progress.find((p) => p.notice)?.notice ?? '', /turned out to be a yes to cookies/);
});

test('a real decline that writes no yes is left alone', async () => {
  const r = run([{ type: 'click', ref: 'e2' }, { type: 'done' }], () => read(['Reject all']), { traces: (n) => (n === 0 ? [] : [{ name: 'cookieconsent_status', value: 'deny' }]) });
  assert.equal(await r.done, 'done');
  assert.deepEqual(r.cleared, []);
});

test('Enter in a field of a consent form whose default button is masked never reaches the page', async () => {
  const page: ActionDigest = { ...PAGE, elements: [{ ref: 'e3', role: 'textbox', name: 'Your email', visible: true, enabled: true }] };
  const executed: AgentAction[] = [];
  let i = 0;
  const proposals: AgentAction[] = [{ type: 'fill', ref: 'e3', value: 'a@b.c\n' }, { type: 'done' }];
  const progress: RunProgress[] = [];
  const deps: RunDeps = {
    openTarget: () => ({ webContents: FAKE, shared: false }),
    navigate: async () => {},
    buildDigest: async () => page,
    proposeAction: async () => proposals[Math.min(i++, 1)]!,
    executeAction: async (_t, a) => void executed.push(a),
    destroy: () => {},
    consentContext: async () => null,
    consentPress: { read: async () => ({ ...read(['Your email']), submit: ['Close', '同意する'] }), traces: async () => [] },
  };
  assert.equal(await startRun('read', page.url, (p) => progress.push(p), deps), 'done');
  assert.deepEqual(executed, []);
  assert.match(progress.find((p) => p.rejected)?.reason ?? '', /could not tell what "Close \/ 同意する"/);
});

test('a page that cannot be read refuses the press', async () => {
  const r = run([{ type: 'click', ref: 'e1' }, { type: 'done' }], () => {
    throw new Error('the page did not answer');
  });
  assert.equal(await r.done, 'done');
  assert.deepEqual(r.executed, []);
  assert.match(r.progress.find((p) => p.rejected)?.reason ?? '', /could not read what "dismiss cookie message" belongs to/);
});
