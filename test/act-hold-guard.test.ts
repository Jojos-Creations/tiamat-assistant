/** A throw while the pause judges a step asks or stops with a notice; it never reaches the run as an exception, and nothing is pressed. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { judgeSafely, guardHold } from '../main/electron/hold-guard.js';
import { stepPause } from '../main/electron/act-step-pause.js';
import { isPauseNotice, PAUSE_NOTICES } from '../act/pay-step.js';
import type { ActionDigest } from '../act/types.js';

const digest = { url: 'https://httpbin.org/forms/post', title: '', excerpt: '', elements: [{ ref: 'e1', role: 'button', name: 'Submit order', visible: true, enabled: true }] } as unknown as ActionDigest;
const throwing = { ...digest, elements: { find: () => { throw new Error('boom'); } } } as unknown as ActionDigest;

test('a judging throw is taken for an unread step and asked about, with the page host named', () => {
  assert.deepEqual(judgeSafely({ type: 'click', ref: 'e1' }, throwing), { kind: 'send', control: '', host: 'httpbin.org', by: 'unread' });
  assert.deepEqual(judgeSafely({ type: 'navigate', value: 'https://a.example/' }, digest), null, 'control: a step that judges normally is passed through');
});

test('the pause as the run awaits it ends at the step with a notice when anything in it throws, and presses nothing', async () => {
  const hold = stepPause({
    deps: { pressContext: () => { throw new Error('read blew up'); }, buildDigest: async () => digest },
    target: {} as never,
    signal: new AbortController().signal,
    deadline: Date.now() + 60_000,
  });
  const held = await hold({ type: 'click', ref: 'e1' }, digest);
  assert.deepEqual(held, { kind: 'end', result: 'stuck', notice: PAUSE_NOTICES.unjudged });
  assert.ok(isPauseNotice(PAUSE_NOTICES.unjudged));
  assert.deepEqual(await guardHold(async () => ({ kind: 'go' }))({ type: 'click', ref: 'e1' }, digest), { kind: 'go' }, 'control: a pause that does not throw is unchanged');
});

test('a judging throw reaches the person as an ask, not as a crash', async () => {
  const asked: string[] = [];
  const hold = stepPause({
    deps: { askPerson: async (a) => { asked.push(`${a.kind}/${a.by}`); return 'stop'; }, buildDigest: async () => digest },
    target: {} as never,
    signal: new AbortController().signal,
    deadline: Date.now() + 60_000,
  });
  // The pause finds the control once itself; the judge's own look at the page is the second find, and that one throws.
  let finds = 0;
  const judgeThrows = { ...digest, elements: { find: (f: (e: unknown) => boolean) => { if (++finds > 1) throw new Error('boom'); return digest.elements.find(f); } } } as unknown as ActionDigest;
  const held = await hold({ type: 'click', ref: 'e1' }, judgeThrows);
  assert.deepEqual(asked, ['send/unread']);
  assert.deepEqual(held, { kind: 'end', result: 'stopped' });
});
