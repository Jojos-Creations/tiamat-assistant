/**
 * The pieces of the "look" action and the ref-range check that need no Electron: ref ranges, the apply gate for
 * look, the digest clamp's `unlabelled`, what the model is shown (frame=, row=, unlabelled, an attached look),
 * and the loop's handling of a look (cap, failure, the picture riding on the next turn only).
 * The page-side halves are in test/act-gaps-3-electron.test.ts.
 */
import './hostFixture.js';
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { FRAME_REF_BASE, frameIdOfRef, refInRange } from '../act/refs.js';
import { MAX_LOOKS_PER_RUN } from '../act/action-limits.js';
import { applyAction } from '../act/apply.js';
import { clampDigest } from '../act/digest.js';
import { proposeAction, setByokApiKey } from '../act/claude.js';
import { startRun } from '../main/electron/act-service.js';
import type { RunDeps, RunProgress } from '../main/electron/act-run-types.js';
import type { ActionDigest, AgentAction } from '../act/types.js';

afterEach(() => setByokApiKey(null));

test('a frame may only mint refs in its own range, and the top page only below the frame base', () => {
  assert.equal(refInRange('e5', null), true);
  assert.equal(refInRange(`e${FRAME_REF_BASE - 1}`, null), true);
  assert.equal(refInRange(`e${FRAME_REF_BASE + 1}`, null), false, 'a top page seeding its counter high claims a frame');
  assert.equal(refInRange(`e${3 * FRAME_REF_BASE + 7}`, 3), true);
  assert.equal(refInRange('e7', 3), false, 'a frame seeding its counter low claims the top page');
  assert.equal(refInRange(`e${2 * FRAME_REF_BASE + 7}`, 3), false, 'a frame cannot claim another frame');
  assert.equal(refInRange(`e${4 * FRAME_REF_BASE}`, 3), false);
  assert.equal(refInRange('x7', null), false);
  assert.equal(frameIdOfRef('e12'), null);
  assert.equal(frameIdOfRef(`e${3 * FRAME_REF_BASE + 7}`), 3);
});

const DIGEST: ActionDigest = {
  url: 'https://example.com/',
  title: 'Example',
  excerpt: 'text',
  elements: [
    { ref: 'e1', role: 'chart', name: 'unlabelled canvas', visible: true, enabled: true, unlabelled: true },
    { ref: 'e2', role: 'button', name: 'Go', visible: true, enabled: true },
    { ref: 'e3', role: 'image', name: 'Harbour', visible: true, enabled: true },
  ],
};

test('look needs a ref in the digest that is a picture or chart', () => {
  assert.equal(applyAction({ type: 'look', ref: 'e1' }, DIGEST, null).ok, true);
  assert.equal(applyAction({ type: 'look', ref: 'e3' }, DIGEST, null).ok, true);
  assert.match(applyAction({ type: 'look', ref: 'e2' }, DIGEST, null).reason, /image, a chart or a link marked picture/);
  const withThumb: ActionDigest = { ...DIGEST, elements: [...DIGEST.elements, { ref: 'e5', role: 'link', name: 'Keeling curve', visible: true, enabled: true, picture: true }] };
  assert.equal(applyAction({ type: 'look', ref: 'e5' }, withThumb, null).ok, true, 'a link marked picture can be looked at');
  assert.match(applyAction({ type: 'look' }, DIGEST, null).reason, /requires a ref/);
  assert.match(applyAction({ type: 'look', ref: 'e99' }, DIGEST, null).reason, /stale ref/);
});

test('the digest clamp keeps unlabelled only when it is true', () => {
  const out = clampDigest(
    JSON.stringify({ elements: [{ ref: 'e1', role: 'image', name: 'a', unlabelled: true }, { ref: 'e2', role: 'image', name: 'b', unlabelled: 'yes' }] }),
    'https://x.test/',
  );
  assert.equal(out.elements[0]!.unlabelled, true);
  assert.equal(out.elements[1]!.unlabelled, undefined);
  const pics = clampDigest(JSON.stringify({ elements: [{ ref: 'e1', role: 'link', name: 'a', picture: true }, { ref: 'e2', role: 'link', name: 'b', picture: 1 }] }), 'https://x.test/');
  assert.equal(pics.elements[0]!.picture, true);
  assert.equal(pics.elements[1]!.picture, undefined);
});

/** Runs proposeAction against a stubbed fetch and returns the request body it sent. */
async function sentBody(digest: ActionDigest, opts: Parameters<typeof proposeAction>[3] = {}, reply = 'stuck'): Promise<{ body: any; action: AgentAction }> {
  setByokApiKey('test-key');
  const original = globalThis.fetch;
  let body: any;
  globalThis.fetch = (async (_url: unknown, init: { body: string }) => {
    body = JSON.parse(init.body);
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => ({ content: [{ type: 'tool_use', input: { type: reply, ref: 'e1' } }], stop_reason: 'tool_use' }),
    } as Response;
  }) as typeof fetch;
  try {
    const action = await proposeAction('goal', digest, [], opts);
    return { body, action };
  } finally {
    globalThis.fetch = original;
  }
}

const userText = (body: any): string => body.messages[0].content.filter((b: any) => b.type === 'text').map((b: any) => b.text).join('\n');

test('the prompt shows an element\'s frame and table row, and marks an unlabelled picture', async () => {
  const digest: ActionDigest = {
    ...DIGEST,
    elements: [
      { ref: 'e100001', role: 'button', name: 'Pay', visible: true, enabled: true, frame: 'pay.example.net' },
      { ref: 'e4', role: 'link', name: 'Nigeria', visible: true, enabled: true, row: '1 | Nigeria | 227,882,945' },
      DIGEST.elements[0]!,
    ],
  };
  const { body } = await sentBody(digest);
  const text = userText(body);
  assert.match(text, /- ref=e100001 button "Pay" frame="pay\.example\.net"$/m);
  assert.match(text, /- ref=e4 link "Nigeria" row="1 \| Nigeria \| 227,882,945"$/m);
  assert.match(text, /- ref=e1 chart "unlabelled canvas" unlabelled$/m);
  const pic = userText((await sentBody({ ...DIGEST, elements: [{ ref: 'e5', role: 'link', name: 'Keeling curve', visible: true, enabled: true, picture: true }] })).body);
  assert.match(pic, /- ref=e5 link "Keeling curve" picture$/m);
});

test('look is offered only when the turn allows it, and a look the turn did not offer is an error', async () => {
  const off = await sentBody(DIGEST);
  assert.ok(!off.body.tools[0].input_schema.properties.type.enum.includes('look'));
  assert.ok(!off.body.system[0].text.includes('"look"'));
  const on = await sentBody(DIGEST, { canLook: true });
  assert.ok(on.body.tools[0].input_schema.properties.type.enum.includes('look'));
  assert.match(on.body.system[0].text, /action "look"/);
  await assert.rejects(() => sentBody(DIGEST, {}, 'look'), /not available this turn/);
  assert.equal((await sentBody(DIGEST, { canLook: true }, 'look')).action.type, 'look');
});

test('a look rides on the message as an image block with its words', async () => {
  const { body } = await sentBody(DIGEST, { canLook: true, look: { ref: 'e1', name: 'unlabelled canvas', base64: 'AAAA' } });
  const content = body.messages[0].content;
  assert.equal(content[2].type, 'image');
  assert.equal(content[2].source.data, 'AAAA');
  assert.match(content[1].text, /picture you asked to look at \(ref=e1, name="unlabelled canvas"\)/);
  const plain = await sentBody(DIGEST, { canLook: true });
  assert.ok(plain.body.messages[0].content.every((b: any) => b.type === 'text'), 'no image unless the model asked');
});

const FAKE_WC = {} as unknown as import('electron').WebContents;
function loopDeps(propose: RunDeps['proposeAction'], look?: RunDeps['look']): RunDeps {
  return {
    openTarget: () => ({ webContents: FAKE_WC, shared: false }),
    navigate: async () => {},
    buildDigest: async () => DIGEST,
    proposeAction: propose,
    executeAction: async () => {
      throw new Error('a look must never reach executeAction');
    },
    destroy: () => {},
    look,
  };
}

test('a look is captured, attached to the next turn only, and capped per run', async () => {
  const seenOpts: { canLook?: boolean; look?: string }[] = [];
  const lookedAt: string[] = [];
  let turn = 0;
  const deps = loopDeps(
    async (_g, _d, _h, opts) => {
      seenOpts.push({ canLook: opts?.canLook, look: opts?.look?.base64 });
      turn += 1;
      // Four different looks in a row: refs alternate so the loop guard does not reject a repeat.
      if (turn <= 4) return { type: 'look', ref: turn % 2 ? 'e1' : 'e3' };
      return { type: 'done', value: 'ok' };
    },
    async (_t, _d, ref) => {
      lookedAt.push(ref);
      return { ok: true, base64: `img-${lookedAt.length}`, name: ref };
    },
  );
  const progress: RunProgress[] = [];
  const result = await startRun('read the chart', DIGEST.url, (p) => progress.push(p), deps);
  assert.equal(result, 'done');
  assert.equal(lookedAt.length, MAX_LOOKS_PER_RUN, 'the fourth look is refused');
  assert.deepEqual(seenOpts.map((o) => o.look), [undefined, 'img-1', 'img-2', 'img-3', undefined], 'each picture is on exactly the next turn');
  assert.deepEqual(seenOpts.map((o) => o.canLook), [true, true, true, false, false]);
  assert.match(progress[3]!.error ?? '', /no looks left/);
});

test('a look that fails tells the model why, and attaches nothing', async () => {
  const errors: (string | undefined)[] = [];
  const attached: (string | undefined)[] = [];
  let turn = 0;
  const deps = loopDeps(
    async (_g, _d, _h, opts) => {
      attached.push(opts?.look?.base64);
      errors.push(opts?.lastError);
      turn += 1;
      return turn === 1 ? { type: 'look', ref: 'e1' } : { type: 'done', value: 'x' };
    },
    async () => ({ ok: false, error: 'the page is showing a human check, which is left to the person; no picture of it is taken' }),
  );
  await startRun('g', DIGEST.url, () => {}, deps);
  assert.match(errors[1] ?? '', /look failed: the page is showing a human check/);
  assert.equal(attached[1], undefined);
});

test('without a look dependency the model is never offered one', async () => {
  const offered: (boolean | undefined)[] = [];
  const deps = loopDeps(async (_g, _d, _h, opts) => {
    offered.push(opts?.canLook);
    return { type: 'done', value: 'x' };
  });
  await startRun('g', DIGEST.url, () => {}, deps);
  assert.deepEqual(offered, [false]);
});
