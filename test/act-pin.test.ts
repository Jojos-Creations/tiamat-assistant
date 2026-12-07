/** The pin action: the model keeps a page for the person's digest without touching the page, a few times per run. */

import '../test/hostFixture.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_PINS_PER_RUN } from '../act/action-limits.js';
import { applyAction } from '../act/apply.js';
import { buildMessagesBody, parseProposedAction } from '../act/prompt.js';
import { startRun } from '../main/electron/act-service.js';
import type { RunDeps, RunProgress } from '../main/electron/act-run-types.js';
import { runModeLimits } from '../act/run-modes.js';
import type { ActionDigest, AgentAction } from '../act/types.js';

const page = (n: number): ActionDigest => ({
  url: `https://example.com/item/${n}`,
  title: `Item ${n}`,
  excerpt: 'An item.',
  elements: [{ ref: 'r1', role: 'link', name: 'Next', visible: true, enabled: true }],
});

const FAKE_WC = {} as unknown as import('electron').WebContents;

test('a pin needs a note and no ref', () => {
  assert.deepEqual(applyAction({ type: 'pin', value: 'cheapest so far: $12' }, page(1), null), { ok: true, reason: 'valid' });
  assert.match(applyAction({ type: 'pin' }, page(1), null).reason, /pin requires a note/);
  assert.match(applyAction({ type: 'pin', value: '  ' }, page(1), null).reason, /pin requires a note/);
});

test('pin is in the tool schema and the prompt, and a pin reply parses', () => {
  const body = buildMessagesBody('claude-haiku-5-5', { goal: 'g', digest: page(1), history: [] }) as {
    tools: { input_schema: { properties: { type: { enum: string[] } } } }[];
    system: { text: string }[];
  };
  assert.ok(body.tools[0]!.input_schema.properties.type.enum.includes('pin'));
  assert.match(body.system[0]!.text, /- pin keeps the current page for the user's digest/);
  const parsed = parseProposedAction({ content: [{ type: 'tool_use', input: { type: 'pin', value: 'the answer' } }] }, false);
  assert.deepEqual(parsed, { action: { type: 'pin', value: 'the answer' } });
});

test('a pin never reaches the page, a page pins once, and a run gets a handful of pins', async () => {
  let n = 0;
  let current = page(0);
  const proposals: AgentAction[] = [
    { type: 'pin', value: 'first find' },
    { type: 'pin', value: 'the same page again' },
  ];
  // A fresh page and a pin on it, until one past the cap.
  for (let i = 1; i <= MAX_PINS_PER_RUN; i++) proposals.push({ type: 'navigate', value: page(i).url }, { type: 'pin', value: `find ${i}` });
  proposals.push({ type: 'done', value: 'ok' });
  const executed: AgentAction[] = [];
  const deps: RunDeps = {
    openTarget: () => ({ webContents: FAKE_WC, shared: false }),
    navigate: async () => {},
    buildDigest: async () => current,
    proposeAction: async () => proposals[n++]!,
    executeAction: async (_t, action) => {
      if (action.type === 'pin') throw new Error('a pin must never reach executeAction');
      executed.push(action);
      current = page(Number(action.value!.split('/').at(-1)));
    },
    destroy: () => {},
  };
  const progress: RunProgress[] = [];
  // Accurate, whose 25 steps fit a run that pins a page after each of a cap's worth of navigations.
  const result = await startRun('collect finds', page(0).url, (p) => progress.push(p), deps, undefined, { mode: 'accurate' });
  assert.equal(result, 'done');
  const pins = progress.filter((p) => p.action?.type === 'pin');
  assert.deepEqual(
    pins.map((p) => [p.digestSummary.url, p.error ?? 'kept']),
    [
      [page(0).url, 'kept'],
      [page(0).url, 'this page is already pinned'],
      ...Array.from({ length: MAX_PINS_PER_RUN - 1 }, (_, i) => [page(i + 1).url, 'kept']),
      [page(MAX_PINS_PER_RUN).url, `no pins left: a run gets ${MAX_PINS_PER_RUN}`],
    ],
  );
  assert.equal(executed.length, MAX_PINS_PER_RUN, 'only the navigations reached the page');
});

test('a count over twelve pages keeps its running total to the last page: the twelfth pin is kept and carries 12', async () => {
  const PAGES = 12;
  assert.ok(MAX_PINS_PER_RUN >= PAGES, 'positive control: the limit lets twelve pages pin');
  let n = 0;
  let current = page(1);
  const proposals: AgentAction[] = [];
  for (let i = 1; i <= PAGES; i++) {
    proposals.push({ type: 'pin', value: `page ${i}: 1 found; running total ${i}` });
    if (i < PAGES) proposals.push({ type: 'navigate', value: page(i + 1).url });
  }
  proposals.push({ type: 'done', value: '12' });
  const deps: RunDeps = {
    openTarget: () => ({ webContents: FAKE_WC, shared: false }),
    navigate: async () => {},
    buildDigest: async () => current,
    proposeAction: async () => proposals[n++]!,
    executeAction: async (_t, action) => { current = page(Number(action.value!.split('/').at(-1))); },
    destroy: () => {},
  };
  const progress: RunProgress[] = [];
  const result = await startRun('count the finds on every page', page(1).url, (p) => progress.push(p), deps, undefined, { mode: 'accurate' });
  assert.equal(result, 'done');
  const pins = progress.filter((p) => p.action?.type === 'pin');
  assert.equal(pins.length, PAGES);
  assert.deepEqual(pins.filter((p) => p.error).map((p) => p.error), [], 'no pin was refused');
  assert.equal(pins.at(-1)!.action!.value, 'page 12: 1 found; running total 12', 'the final pin carries the whole tally');
});

test('kept pins do not use up steps: a Fast run that pins five pages still gets all its steps on the page', async () => {
  const fast = runModeLimits('fast').maxTurns;
  let n = 0;
  let pins = 0;
  let current = page(0);
  let clicks = 0;
  const deps: RunDeps = {
    openTarget: () => ({ webContents: FAKE_WC, shared: false }),
    navigate: async () => {},
    buildDigest: async () => current,
    // Pin each fresh page, then step to the next one, and never finish: the step cap ends the run.
    proposeAction: async () => (n++ % 2 === 0 && pins < MAX_PINS_PER_RUN ? (pins++, { type: 'pin', value: `find ${pins}` }) : { type: 'navigate', value: page(n).url }),
    executeAction: async (_t, action) => {
      clicks += 1;
      current = page(Number(action.value!.split('/').at(-1)));
    },
    destroy: () => {},
  };
  const progress: RunProgress[] = [];
  const result = await startRun('collect finds', page(0).url, (p) => progress.push(p), deps, undefined, { mode: 'fast' });
  assert.equal(result, 'stuck');
  assert.equal(progress.filter((p) => p.action?.type === 'pin' && !p.error).length, Math.min(MAX_PINS_PER_RUN, fast), 'a pin on each page the steps reached');
  assert.equal(clicks, fast, 'every Fast step went to the page');
  assert.equal(progress.filter((p) => p.stuckReason === 'cap').length, 1, 'only the real last step says the cap ended the run');
});

test('spread is in the tool schema and the prompt, and the server takes it in a history', async () => {
  const body = buildMessagesBody('claude-haiku-5-5', { goal: 'g', digest: page(1), history: [] }) as {
    tools: { input_schema: { properties: { type: { enum: string[] } } } }[];
    system: { text: string }[];
  };
  assert.ok(body.tools[0]!.input_schema.properties.type.enum.includes('spread'));
  assert.match(body.system[0]!.text, /- spread, only when the goal asks for each page/);
  assert.deepEqual(parseProposedAction({ content: [{ type: 'tool_use', input: { type: 'spread' } }] }, false), { action: { type: 'spread' } });
  assert.deepEqual(applyAction({ type: 'spread' }, page(1), null), { ok: true, reason: 'valid' });
  const { parseFundedTurn } = await import('../server/allowance/src/validate.js');
  const parsed = parseFundedTurn({ runId: 'run-12345678', fallback: false, turn: { goal: 'g', digest: page(1), history: [{ type: 'pin', value: 'a' }, { type: 'spread' }] } });
  assert.deepEqual(parsed.turn.history.at(-1), { type: 'spread' });
});

test('a spread never reaches the page, does not use up a step, and counts once', async () => {
  const fast = runModeLimits('fast').maxTurns;
  let n = 0;
  let current = page(0);
  let steps = 0;
  const proposals: AgentAction[] = [{ type: 'pin', value: 'source 0' }, { type: 'spread' }, { type: 'navigate', value: page(1).url }, { type: 'spread' }];
  const deps: RunDeps = {
    openTarget: () => ({ webContents: FAKE_WC, shared: false }),
    navigate: async () => {},
    buildDigest: async () => current,
    proposeAction: async () => proposals[n++] ?? { type: 'navigate', value: page(n).url },
    executeAction: async (_t, action) => {
      if (action.type === 'spread') throw new Error('a spread must never reach executeAction');
      steps += 1;
      current = page(Number(action.value!.split('/').at(-1)));
    },
    destroy: () => {},
  };
  const progress: RunProgress[] = [];
  const result = await startRun('each source in its own pinned workspace', page(0).url, (p) => progress.push(p), deps, undefined, { mode: 'fast' });
  assert.equal(result, 'stuck');
  assert.deepEqual(
    progress.filter((p) => p.action?.type === 'spread').map((p) => p.error ?? 'kept'),
    ['kept', 'spread is already asked for; pin pages or finish'],
  );
  // The pin and the first spread give their turns back; the refused second spread uses one.
  assert.equal(steps, fast - 1);
});

test('the system prompt asks for answers from the pages, flagged when from memory, and newest-first for latest items', () => {
  const body = buildMessagesBody('claude-haiku-5-5', { goal: 'g', digest: page(1), history: [] }) as { system: { text: string }[] };
  const text = body.system[0]!.text;
  assert.match(text, /from your own knowledge instead must say so/);
  assert.match(text, /latest, newest or most recent items, use the page's own sort or date filter/);
});
