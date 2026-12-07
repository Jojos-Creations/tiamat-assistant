/** The press, drag and dialog actions: what the validator accepts, what the prompt offers, how a dialog reaches the model. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyAction } from '../act/apply.js';
import { ACTION_TYPES } from '../act/action-limits.js';
import { ACTION_TYPE_LIST } from '../act/action-types.js';
import { buildMessagesBody, parseProposedAction } from '../act/prompt.js';
import { parseDialogAnswer, parseKey } from '../act/widget-actions.js';
import { pressAsJudged } from '../act/press-judged.js';
import { judgeStep } from '../act/pay-step.js';
import type { ActionDigest, AgentAction } from '../act/types.js';
import { DialogOpenError, dialogNote, openDialogOf, raceDialog, setOpenDialog } from '../main/electron/dialog-state.js';
import { COVERED_STOP } from '../main/electron/act-covered.js';

const el = (ref: string, role: string, name: string, enabled = true) => ({ ref, role, name, visible: true, enabled });
const digest: ActionDigest = {
  url: 'https://example.com/',
  title: 'Example',
  excerpt: 'text',
  elements: [el('e1', 'textbox', 'Input'), el('e2', 'button', 'Pay now'), el('e3', 'clickable', 'Box A'), el('e4', 'clickable', 'Box B'), el('e5', 'button', 'Off', false)],
};
const check = (a: AgentAction) => applyAction(a, digest, null);

test('the three new action types are in the closed set, the tool schema and the parser', () => {
  for (const t of ['press', 'drag', 'dialog']) {
    assert.ok(ACTION_TYPES.has(t as never), `${t} is in the validator's set`);
    assert.ok((ACTION_TYPE_LIST as readonly string[]).includes(t));
  }
  const body = buildMessagesBody('claude-haiku-5-5', { goal: 'g', digest, history: [] }) as { tools: { input_schema: { properties: { type: { enum: string[] } } } }[]; system: { text: string }[] };
  const offered = body.tools[0]!.input_schema.properties.type.enum;
  for (const t of ['press', 'drag', 'dialog']) assert.ok(offered.includes(t), `${t} is offered to the model`);
  assert.match(body.system[0]!.text, /- press sends one key/);
  assert.match(body.system[0]!.text, /- drag picks up/);
  assert.match(body.system[0]!.text, /- dialog answers a JavaScript alert/);
  const parsed = parseProposedAction({ content: [{ type: 'tool_use', input: { type: 'drag', ref: 'e3', value: 'e4' } }] }, false);
  assert.deepEqual(parsed, { action: { type: 'drag', ref: 'e3', value: 'e4' } });
});

test('press takes a named key, Shift+Tab or one character, and nothing else', () => {
  assert.equal(parseKey('tab'), 'Tab');
  assert.equal(parseKey('Shift+Tab'), 'Shift+Tab');
  assert.equal(parseKey(' '), 'Space');
  assert.equal(parseKey('a'), 'a');
  assert.equal(parseKey('esc'), 'Escape');
  assert.equal(parseKey('Control+a'), null, 'browser shortcuts are not the page\'s');
  assert.equal(parseKey('Meta+q'), null);
  assert.equal(parseKey('hello'), null);
  assert.ok(check({ type: 'press', value: 'Tab' }).ok, 'Tab needs no ref');
  assert.ok(check({ type: 'press', ref: 'e1', value: 'Tab' }).ok);
  assert.match(check({ type: 'press', value: 'Control+a' }).reason, /needs a key/);
  assert.match(check({ type: 'press' }).reason, /needs a key/);
});

test('Enter, Space, Delete and Backspace must name a control, so the pause before paying can judge what they act on', () => {
  assert.match(check({ type: 'press', value: 'Delete' }).reason, /needs the ref/);
  assert.match(check({ type: 'press', value: 'Backspace' }).reason, /needs the ref/);
  assert.match(check({ type: 'press', value: 'Enter' }).reason, /needs the ref/);
  assert.match(check({ type: 'press', value: 'Space' }).reason, /needs the ref/);
  assert.ok(check({ type: 'press', ref: 'e2', value: 'Enter' }).ok);
  assert.match(check({ type: 'press', ref: 'e9', value: 'Tab' }).reason, /stale ref/);
  assert.match(check({ type: 'press', ref: 'e5', value: 'Tab' }).reason, /disabled/);
  // The pause and the consent guard see the click or submit an Enter amounts to, not an unknown action type.
  assert.deepEqual(pressAsJudged({ type: 'press', ref: 'e2', value: 'Enter' }, digest), { type: 'click', ref: 'e2' });
  assert.deepEqual(pressAsJudged({ type: 'press', ref: 'e1', value: 'Enter' }, digest), { type: 'submit', ref: 'e1' });
  const tab: AgentAction = { type: 'press', ref: 'e1', value: 'Tab' };
  assert.equal(pressAsJudged(tab, digest), tab, 'a key that presses nothing is left as it is');
});

test('Delete and Backspace on a draggable or a dropzone box named like a pay step are judged as a click, and the pause asks', () => {
  // These boxes were role "clickable" before the digest told them apart, and a clickable one was judged as a click.
  for (const role of ['clickable', 'draggable', 'dropzone']) {
    const page: ActionDigest = { url: 'https://shop.example/', title: 'Shop', excerpt: 'text', elements: [el('e1', role, 'Pay now'), el('e2', role, 'Box')] };
    for (const key of ['Delete', 'Backspace']) {
      const judged = pressAsJudged({ type: 'press', ref: 'e1', value: key }, page);
      assert.deepEqual(judged, { type: 'click', ref: 'e1' }, `${key} on a ${role} box`);
      assert.equal(judgeStep(judged, page)?.kind, 'pay', `${key} on a ${role} box named Pay now asks`);
    }
    assert.deepEqual(pressAsJudged({ type: 'press', ref: 'e1', value: 'Enter' }, page), { type: 'click', ref: 'e1' }, `Enter on a ${role} box`);
  }
  // Negative control: a field is not pressed by Delete, so it is left as a raw press and asks nothing.
  const field: ActionDigest = { ...digest, elements: [el('e1', 'textbox', 'Pay now')] };
  const raw = pressAsJudged({ type: 'press', ref: 'e1', value: 'Delete' }, field);
  assert.equal(raw.type, 'press');
  assert.equal(judgeStep(raw, field), null);
});

test('drag needs two different refs that are both on the page and enabled', () => {
  assert.ok(check({ type: 'drag', ref: 'e3', value: 'e4' }).ok);
  assert.match(check({ type: 'drag', ref: 'e3' }).reason, /needs ref .* and value/);
  assert.match(check({ type: 'drag', ref: 'e3', value: 'e3' }).reason, /two different refs/);
  assert.match(check({ type: 'drag', ref: 'e3', value: 'e9' }).reason, /stale ref: e9/);
  assert.match(check({ type: 'drag', ref: 'e5', value: 'e3' }).reason, /disabled/);
});

test('dialog takes accept, dismiss or a prompt answer, and no ref; a yes needs a box the page notes', () => {
  const noted = { ...digest, box: 'Sure?' };
  const spoofed = { ...digest, excerpt: `${dialogNote({ type: 'confirm', message: 'Sure?', defaultPrompt: '' })} text` };
  assert.match(applyAction({ type: 'dialog', value: 'accept' }, spoofed, null).reason, /no JavaScript box is noted/, 'the note\'s words in the page\'s text are not a box the browser saw');
  assert.ok(applyAction({ type: 'dialog', value: 'accept' }, noted, null).ok);
  assert.ok(applyAction({ type: 'dialog', value: 'tiamat' }, noted, null).ok);
  assert.ok(check({ type: 'dialog', value: 'dismiss' }).ok, 'dismissing needs no box');
  assert.match(check({ type: 'dialog', value: 'accept' }).reason, /no JavaScript box is noted/);
  assert.match(check({ type: 'dialog', ref: 'e1', value: 'accept' }).reason, /takes no ref/);
  assert.deepEqual(parseDialogAnswer('accept'), { accept: true });
  assert.deepEqual(parseDialogAnswer('Dismiss'), { accept: false });
  assert.deepEqual(parseDialogAnswer('tiamat'), { accept: true, text: 'tiamat' });
});

test('a dialog that is open ends a script wait at once, and the note tells the model how to answer', async () => {
  const page = {};
  assert.equal(openDialogOf(page), undefined);
  // A script that never answers (the page is blocked behind the dialog) must not hold the run for its whole timeout.
  const never = new Promise<string>(() => {});
  const waiting = raceDialog(page, never);
  setOpenDialog(page, { type: 'prompt', message: 'Please enter\nyour name', defaultPrompt: '' });
  await assert.rejects(waiting, (e: unknown) => e instanceof DialogOpenError && /prompt box/.test((e as Error).message));
  assert.equal(openDialogOf(page)?.message, 'Please enter your name', 'the page\'s words are put on one line');
  await assert.rejects(raceDialog(page, Promise.resolve('late')), DialogOpenError, 'with one already open the wait fails before it starts');
  assert.match(dialogNote(openDialogOf(page)!), /dialog action/);
  setOpenDialog(page, null);
  assert.equal(await raceDialog(page, Promise.resolve('fine')), 'fine', 'once answered, scripts run again');
});

test('a dialog message from the page is bounded', () => {
  const page = {};
  setOpenDialog(page, { type: 'alert', message: 'x'.repeat(5000), defaultPrompt: 'y'.repeat(5000) });
  assert.equal(openDialogOf(page)!.message.length, 300);
  assert.equal(openDialogOf(page)!.defaultPrompt.length, 100);
});
