/** The words the Assistant's window shows for a run, a wall, a step and the key store: what each state of a run is called to the person. */
import './support/dom-harness.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeActStatus, lastRunIssue } from '../renderer/ActStatusBar.js';
import { keyStatusMessage } from '../renderer/KeyBox.js';
import { describeWall } from '../renderer/assistant/describeWall.js';
import { formatReceiptAction } from '../renderer/ActReceipt.js';
import { describeRunOutcome } from '../renderer/AssistantPanel.js';
import { describeStep, stepCount } from '../renderer/assistant/describeStep.js';
import { fieldHint } from '../renderer/assistant/AssistantFooter.js';
import type { RunProgress } from '../main/electron/act-run-types.js';

test('describeWall words each wall state', () => {
  assert.equal(describeWall(null), null);
  assert.equal(describeWall({ type: 'wall-detected', kind: 'challenge', reason: 'captcha', url: '' }), 'Complete the check on the page to continue');
  assert.equal(describeWall({ type: 'wall-resumed', kind: 'challenge', url: '' }), null);
  assert.equal(describeWall({ type: 'wall-timeout', kind: 'login', url: '' }), 'Gave up waiting for the page to clear');
});

test('describeStep, stepCount and fieldHint word the Assistant panel', () => {
  const at = { url: 'https://shop.example/cart', title: 'Your cart', elementCount: 5 };
  assert.equal(describeStep(undefined), 'Reading the page');
  assert.equal(describeStep({ turn: 1, digestSummary: at }), 'Reading the page');
  assert.equal(describeStep({ turn: 1, action: { type: 'click', ref: 'r1' }, digestSummary: at }), 'Clicking on Your cart');
  assert.equal(describeStep({ turn: 1, action: { type: 'fill', ref: 'r1', value: 'hunter2' }, digestSummary: at }), 'Typing on Your cart', 'what was typed is never shown');
  assert.equal(describeStep({ turn: 1, action: { type: 'navigate', value: 'https://other.example/a?b=c' }, digestSummary: at }), 'Going to other.example');
  assert.equal(describeStep({ turn: 1, action: { type: 'scroll', value: 'down' }, digestSummary: { ...at, title: '' } }), 'Scrolling shop.example');
  assert.equal(stepCount([{ turn: 1, digestSummary: at }], true, 'https://start.example'), '1 step so far on shop.example');
  assert.equal(stepCount([{ turn: 1, digestSummary: at }, { turn: 2, digestSummary: at }], false, 'https://start.example'), '2 steps on shop.example');
  assert.equal(fieldHint({ pageOpen: false, working: null, asked: true }), 'This page is closed');
  assert.equal(fieldHint({ pageOpen: true, working: 'elsewhere', asked: false }), 'Working on another page…');
  assert.equal(fieldHint({ pageOpen: true, working: null, asked: false }), 'Give me a task');
});

test('formatReceiptAction and describeRunOutcome word a run', () => {
  const digestSummary = { url: 'u', title: 't', elementCount: 0 };
  assert.equal(formatReceiptAction({ turn: 2, digestSummary }), 'Turn 2');
  assert.equal(formatReceiptAction({ turn: 1, digestSummary, action: { type: 'fill', ref: 'r1', value: 'joe' } }), 'fill #r1 "joe"');
  assert.equal(formatReceiptAction({ turn: 1, digestSummary, action: { type: 'click', ref: 'r2', actor: 'human' } }), 'You: click #r2');
  assert.equal(formatReceiptAction({ turn: 3, digestSummary, action: { type: 'done', value: '9 to 5' } }), 'Done: 9 to 5');
  const run = { id: 1, panelId: 'p', goal: 'g', startUrl: 'https://example.com', receipt: [], wall: null };
  assert.equal(describeRunOutcome({ ...run, phase: 'browsing' }), null);
  assert.equal(describeRunOutcome({ ...run, phase: 'stuck', receipt: [{ turn: 1, digestSummary, rejected: true, reason: 'no such ref' }] }), 'Stuck — no such ref');
  assert.equal(describeRunOutcome({ ...run, phase: 'browsing', wall: { type: 'wall-detected', kind: 'login', reason: '', url: '' } }), 'Sign in on the page to continue');
  const capped = [{ turn: 10, digestSummary, stuckReason: 'cap' }];
  assert.match(describeRunOutcome({ ...run, mode: 'fast', phase: 'stuck', receipt: capped })!, /out of steps\. Accurate has more, for lists and comparisons/);
  assert.equal(describeRunOutcome({ ...run, mode: 'accurate', phase: 'stuck', receipt: capped }), 'Stuck — out of steps');
  assert.match(describeRunOutcome({ ...run, mode: 'fast', phase: 'stuck', receipt: [{ turn: 3, digestSummary, stuckReason: 'timeout' }] })!, /Accurate/);
});

test('describeRunOutcome: a stuck run whose last step was on a sign-in or bot-check page says which wall; one with no label keeps the generic words', () => {
  const digestSummary = { url: 'u', title: 't', elementCount: 0 };
  const run = { id: 1, panelId: 'p', goal: 'g', startUrl: 'https://example.com', wall: null, phase: 'stuck' as const };
  const outcome = (wallKind?: 'login' | 'challenge') => describeRunOutcome({ ...run, receipt: [{ turn: 4, digestSummary, ...(wallKind ? { wallKind } : {}) }] });
  assert.equal(outcome('login'), 'Stuck — the page wants a sign-in');
  assert.equal(outcome('challenge'), 'Stuck — the page is checking for a bot');
  const none = outcome();
  assert.ok(none && !/sign-in|bot/.test(none), `negative control: an unlabelled stuck run is not called a wall (got ${none})`);
});

test('keyStatusMessage names each state of the key store', () => {
  assert.equal(keyStatusMessage(null), 'Checking…');
  assert.match(keyStatusMessage(true), /is saved/);
  assert.match(keyStatusMessage(false), /No key saved/);
});

test('describeActStatus and lastRunIssue word a run\'s outcome', () => {
  assert.equal(describeActStatus('browsing'), 'Browsing…');
  assert.equal(describeActStatus('done'), 'Done');
  assert.equal(describeActStatus('stopped'), 'Stopped');
  assert.equal(describeActStatus('stuck'), 'Stuck');
  assert.equal(describeActStatus('stuck', 'no such element'), 'Stuck — no such element');
  const turn = (extra: Partial<RunProgress>): RunProgress => ({ turn: 1, digestSummary: { url: 'u', title: 't', elementCount: 0 }, ...extra });
  assert.equal(lastRunIssue([]), undefined);
  assert.equal(lastRunIssue([turn({ rejected: true, reason: 'bad target' })]), 'bad target');
  assert.equal(lastRunIssue([turn({ error: 'timeout' })]), 'timeout');
});
