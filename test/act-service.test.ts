/**
 * The acting loop's own stop conditions — the code-level half of
 * plans/queue.yaml's act-loop-and-claude-provider evidence bullet 2 ("the
 * hard step cap and per-turn/overall timeout actually stop a run"). The live
 * half of that proof needs a real run against a real page; this half proves
 * the cap holds against a goal that is unreachable by construction, with no
 * Electron window and no network call — RunDeps is entirely faked, so this
 * file never imports actuate.ts or claude.ts (both reach into 'electron',
 * which only resolves under the real Electron runtime).
 */

import '../test/hostFixture.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  startRun,
  cancelRun,
  reportHumanAction,
  handleHumanActionMessage,
  getActiveSharedTargetId,
} from '../main/electron/act-service.js';
import { withTimeout, MAX_TURNS, MAX_PENDING_NOTE_CHARS, MAX_LAST_ERROR_CHARS, clampLastError } from '../main/electron/act-run-limits.js';
import type { PhoneFocusEvent, RunDeps, RunProgress } from '../main/electron/act-run-types.js';
import type { ActionDigest, AgentAction } from '../act/types.js';
import { LIMITS } from '../server/allowance/src/validate.js';

const DIGEST: ActionDigest = {
  url: 'https://example.com/unreachable',
  title: 'A page with one link that never leads anywhere',
  excerpt: 'Nothing here satisfies any goal.',
  elements: [{ ref: 'r1', role: 'link', name: 'Somewhere', visible: true, enabled: true }],
};

/** A WebContents value is never dereferenced by any fake below — any marker will do. */
const FAKE_WEBCONTENTS = {} as unknown as import('electron').WebContents;

function baseDeps(propose: RunDeps['proposeAction']): RunDeps {
  return {
    openTarget: () => ({ webContents: FAKE_WEBCONTENTS, shared: false }),
    navigate: async () => {},
    buildDigest: async () => DIGEST,
    proposeAction: propose,
    executeAction: async () => {},
    destroy: () => {},
  };
}

test('proposing the same action every turn executes it once, then the loop guard rejects every repeat, halting at the step cap', async () => {
  let calls = 0;
  const deps = baseDeps(async () => {
    calls += 1;
    return { type: 'click', ref: 'r1' } satisfies AgentAction;
  });

  const rejections: string[] = [];
  const result = await startRun('reach the unreachable', DIGEST.url, (p) => {
    if (p.rejected && p.reason) rejections.push(p.reason);
  }, deps);

  assert.equal(result, 'stuck');
  assert.equal(calls, MAX_TURNS, 'proposeAction should be asked exactly once per turn, never retried within a turn');
  assert.equal(rejections.length, MAX_TURNS - 1, 'turn 1 executes; every turn after that repeats it and is rejected');
  assert.ok(rejections.every((r) => /loop guard/.test(r)));
});

test('Accurate raises the step cap to its own limit; an unknown mode keeps Fast', async () => {
  const { runModeLimits } = await import('../act/run-modes.js');
  const accurate = runModeLimits('accurate').maxTurns;
  assert.ok(accurate > MAX_TURNS, 'Accurate must allow more steps than Fast');
  for (const [mode, expected] of [['accurate', accurate], ['fast', MAX_TURNS], ['forever', MAX_TURNS]] as const) {
    let calls = 0;
    const deps = baseDeps(async () => {
      calls += 1;
      return { type: 'click', ref: `ghost-${calls}` } satisfies AgentAction;
    });
    const result = await startRun('reach the unreachable', DIGEST.url, () => {}, deps, undefined, { mode: mode as 'fast' });
    assert.equal(result, 'stuck', mode);
    assert.equal(calls, expected, mode);
  }
});

test('every model call of a run carries its run id and step mode, which the allowance server bills and caps by', async () => {
  for (const mode of ['fast', 'accurate'] as const) {
    const seen: { runId?: string; mode?: string }[] = [];
    const deps = baseDeps(async (_g, _d, _h, opts) => {
      seen.push({ runId: opts?.runId, mode: opts?.mode });
      return seen.length < 3 ? ({ type: 'click', ref: 'r1', value: String(seen.length) } satisfies AgentAction) : ({ type: 'done' } satisfies AgentAction);
    });
    await startRun('a goal', DIGEST.url, () => {}, deps, undefined, { mode });
    assert.equal(seen.length, 3);
    assert.ok(seen[0]!.runId, 'a run id');
    assert.ok(seen.every((s) => s.runId === seen[0]!.runId && s.mode === mode), JSON.stringify(seen));
  }
});

test('a persistently stale ref (never identical twice, so never caught by the loop guard) still halts at the step cap', async () => {
  let calls = 0;
  const deps = baseDeps(async () => {
    calls += 1;
    return { type: 'click', ref: `ghost-${calls}` } satisfies AgentAction;
  });

  const rejections: string[] = [];
  const result = await startRun('reach the unreachable', DIGEST.url, (p) => {
    if (p.rejected && p.reason) rejections.push(p.reason);
  }, deps);

  assert.equal(result, 'stuck');
  assert.equal(calls, MAX_TURNS);
  assert.equal(rejections.length, MAX_TURNS);
  assert.ok(rejections.every((r) => /stale ref/.test(r)), 'every rejection should be the stale-ref reason, not the loop guard');
});

test('executeAction throwing (a live DOM race: the ref vanished between buildDigest and execution, e.g. an earlier action in-flight navigated) is a failed turn, never a crash', async () => {
  // Caught live against gov.uk: an action can pass applyAction's check
  // against that turn's digest and still fail to execute because the real
  // page changed in the gap between the two. Regression test for the bug,
  // not a hypothetical.
  let calls = 0;
  let executeCalls = 0;
  const deps: RunDeps = {
    // value varies each call so this never looks like a repeat to the loop
    // guard (which compares type+ref+value) — otherwise turn 2 onward would
    // be rejected as identical to turn 1 and executeAction would only run
    // once, which is not the failure mode being reproduced here.
    ...baseDeps(async () => {
      calls += 1;
      return { type: 'click', ref: 'r1', value: `attempt-${calls}` } satisfies AgentAction;
    }),
    executeAction: async () => {
      executeCalls += 1;
      throw new Error('click: ref r1 not found in the live page');
    },
  };

  const errors: string[] = [];
  const result = await startRun('reach the unreachable', DIGEST.url, (p) => {
    if (p.error) errors.push(p.error);
  }, deps);

  assert.equal(result, 'stuck', 'a run that can never execute anything should exhaust the cap, never crash');
  assert.equal(executeCalls, MAX_TURNS);
  assert.equal(errors.length, MAX_TURNS);
  assert.ok(errors.every((e) => /not found in the live page/.test(e)));
});

test("a remark an action returns (a page's own text) reaches the next proposal cut to MAX_PENDING_NOTE_CHARS", async () => {
  const notes: (string | undefined)[] = [];
  let calls = 0;
  const deps: RunDeps = {
    ...baseDeps(async (_goal, _digest, _history, opts) => {
      calls += 1;
      notes.push(opts?.note);
      return { type: 'click', ref: 'r1', value: `attempt-${calls}` } satisfies AgentAction;
    }),
    executeAction: async () => 'page text '.repeat(25_000),
  };
  await startRun('reach the unreachable', DIGEST.url, () => {}, deps);
  assert.equal(notes[0], undefined, 'nothing has been returned before the first turn');
  assert.ok(notes.length > 1);
  assert.equal(MAX_PENDING_NOTE_CHARS, 4000);
  for (const note of notes.slice(1)) assert.equal(note?.length, MAX_PENDING_NOTE_CHARS, 'a 250,000-character remark is cut, not forwarded');
});

test('clampLastError keeps a short error whole and cuts a long one to under the funded limit, ending in an ellipsis', () => {
  assert.ok(MAX_LAST_ERROR_CHARS < LIMITS.lastError, 'the clamp sits under the limit the funded validator enforces');
  assert.equal(clampLastError('click: ref e3 not found'), 'click: ref e3 not found');
  const exact = 'x'.repeat(MAX_LAST_ERROR_CHARS);
  assert.equal(clampLastError(exact), exact, 'a message exactly at the clamp is left alone');
  const cut = clampLastError('heading '.repeat(700));
  assert.ok(cut.length <= MAX_LAST_ERROR_CHARS && cut.length < LIMITS.lastError);
  assert.ok(cut.endsWith('\u2026'), 'the cut ends in an ellipsis');
  assert.ok(!/\s\u2026$/.test(cut), 'no space dangles before the ellipsis');
});

test('an error longer than the funded limit (a read miss listing 80 headings, a long stale ref) reaches the next proposal clamped', async () => {
  const seen: (string | undefined)[] = [];
  let calls = 0;
  const longRef = 'e'.repeat(5_000);
  const deps: RunDeps = {
    ...baseDeps(async (_goal, _digest, _history, opts) => {
      calls += 1;
      seen.push(opts?.lastError);
      // Odd turns throw from the page (a read miss); even turns propose a ref the digest does not have.
      return calls % 2 === 1
        ? ({ type: 'click', ref: 'r1', value: `attempt-${calls}` } satisfies AgentAction)
        : ({ type: 'click', ref: `${longRef}${calls}` } satisfies AgentAction);
    }),
    executeAction: async () => {
      throw new Error(`read: no heading matches "zzz"; headings on this page: ${'Heading number 1234, '.repeat(250)}`);
    },
  };
  const progress: string[] = [];
  await startRun('reach the unreachable', DIGEST.url, (p) => {
    if (p.error) progress.push(p.error);
    if (p.reason) progress.push(p.reason);
  }, deps);

  const errors = seen.filter((e): e is string => typeof e === 'string');
  assert.ok(errors.length >= 4, 'the model was told about errors on several turns');
  assert.ok(errors.some((e) => /^read: no heading matches/.test(e)), 'a thrown page error arrives');
  assert.ok(errors.some((e) => /^stale ref/.test(e)), 'a rejected action arrives');
  for (const e of errors) {
    assert.ok(e.length < LIMITS.lastError, `an error of ${e.length} characters is under the funded limit`);
    assert.ok(e.endsWith('\u2026'), 'a cut error ends in an ellipsis');
  }
});

test('proposeAction throwing every turn (a transport failure or its own per-call timeout) is treated as a failed turn, not retried forever', async () => {
  let calls = 0;
  const deps = baseDeps(async () => {
    calls += 1;
    throw new Error('Claude call timed out after 30000ms');
  });

  const errors: string[] = [];
  const result = await startRun('reach the unreachable', DIGEST.url, (p) => {
    if (p.error) errors.push(p.error);
  }, deps);

  assert.equal(result, 'stuck');
  assert.equal(calls, MAX_TURNS);
  assert.equal(errors.length, MAX_TURNS);
});

test('a permanent API error (e.g. insufficient credit balance, 400) stops the run after one attempt, not MAX_TURNS retries, and tags stuckReason: \'error\'', async () => {
  let calls = 0;
  const deps = baseDeps(async () => {
    calls += 1;
    const err = new Error('Claude API error (400): Your credit balance is too low to access the Anthropic API.');
    (err as Error & { status: number }).status = 400;
    throw err;
  });

  const errors: string[] = [];
  const progressed: Array<{ stuckReason?: string }> = [];
  const result = await startRun('reach the unreachable', DIGEST.url, (p) => {
    if (p.error) errors.push(p.error);
    progressed.push(p);
  }, deps);

  assert.equal(result, 'stuck');
  assert.equal(calls, 1);
  assert.equal(errors.length, 1);
  // New behavior from the StuckReason merge: this fail-fast path skips
  // finishStuck entirely (see act-service.ts), so 'error' has to be tagged
  // on the same onProgress call that already carries the error message —
  // it's the only chance this path gets to say why, distinct from 'model' /
  // 'cap' / 'timeout'.
  assert.equal(progressed.length, 1);
  assert.equal(progressed[0]!.stuckReason, 'error');
});

test('a retryable API error (e.g. 429 rate limit) keeps retrying to the step cap, unlike a permanent one', async () => {
  let calls = 0;
  const deps = baseDeps(async () => {
    calls += 1;
    const err = new Error('Claude API error (429): rate limited');
    (err as Error & { status: number }).status = 429;
    throw err;
  });

  const result = await startRun('reach the unreachable', DIGEST.url, () => {}, deps);

  assert.equal(result, 'stuck');
  assert.equal(calls, MAX_TURNS);
});

test('the model proposing "done" ends the run immediately, well under the step cap', async () => {
  let calls = 0;
  const deps = baseDeps(async () => {
    calls += 1;
    return { type: 'done' } satisfies AgentAction;
  });

  const result = await startRun('a reachable goal', DIGEST.url, () => {}, deps);

  assert.equal(result, 'done');
  assert.equal(calls, 1);
});

test('the model proposing "stuck" ends the run immediately with that outcome', async () => {
  const deps = baseDeps(async () => ({ type: 'stuck' }) satisfies AgentAction);
  const result = await startRun('a reachable goal', DIGEST.url, () => {}, deps);
  assert.equal(result, 'stuck');
});

test('cancelRun() stops an in-flight run before it reaches the step cap', async () => {
  let calls = 0;
  const deps = baseDeps(async () => {
    calls += 1;
    return { type: 'click', ref: 'r1' } satisfies AgentAction;
  });

  const runPromise = startRun('reach the unreachable', DIGEST.url, () => {}, deps);
  cancelRun();
  const result = await runPromise;

  assert.equal(result, 'stopped');
  assert.ok(calls < MAX_TURNS, 'should stop well before exhausting the cap');
});

test('a successful turn\'s progress carries whatever captureScreenshot produced', async () => {
  const deps: RunDeps = {
    ...baseDeps(async () => ({ type: 'done', value: 'the answer' }) satisfies AgentAction),
    captureScreenshot: async () => 'data:image/png;base64,FAKE',
  };

  const progressed: Array<{ screenshot?: string }> = [];
  const result = await startRun('a reachable goal', DIGEST.url, (p) => progressed.push(p), deps);

  assert.equal(result, 'done');
  assert.equal(progressed.length, 1);
  assert.equal(progressed[0]!.screenshot, 'data:image/png;base64,FAKE');
});

test('captureScreenshot throwing is swallowed — a capture failure never fails the turn or the run', async () => {
  const deps: RunDeps = {
    ...baseDeps(async () => ({ type: 'done' }) satisfies AgentAction),
    captureScreenshot: async () => {
      throw new Error('capturePage failed: window destroyed mid-capture');
    },
  };

  const progressed: Array<{ screenshot?: string }> = [];
  const result = await startRun('a reachable goal', DIGEST.url, (p) => progressed.push(p), deps);

  assert.equal(result, 'done', 'a screenshot failure must never surface as a run failure');
  assert.equal(progressed[0]!.screenshot, undefined);
});

test('no captureScreenshot dep at all (the plain baseDeps fakes used elsewhere in this file) still runs cleanly with no screenshot', async () => {
  const deps = baseDeps(async () => ({ type: 'done' }) satisfies AgentAction);
  const progressed: Array<{ screenshot?: string }> = [];
  const result = await startRun('a reachable goal', DIGEST.url, (p) => progressed.push(p), deps);

  assert.equal(result, 'done');
  assert.equal(progressed[0]!.screenshot, undefined);
});

test('"done" carrying an answer in value is passed through to onProgress\'s action untouched', async () => {
  const deps = baseDeps(async () => ({ type: 'done', value: 'United States v. Moore' }) satisfies AgentAction);
  const progressed: AgentAction[] = [];
  await startRun('find the featured article', DIGEST.url, (p) => {
    if (p.action) progressed.push(p.action);
  }, deps);

  assert.equal(progressed.length, 1);
  assert.equal(progressed[0]!.value, 'United States v. Moore');
});

test('a persistTurn dep that always throws is swallowed and never fails the turn or the run', async () => {
  let calls = 0;
  let persistCalls = 0;
  const deps: RunDeps = {
    ...baseDeps(async () => {
      calls += 1;
      return { type: 'click', ref: 'r1', value: `attempt-${calls}` } satisfies AgentAction;
    }),
    persistTurn: async () => {
      persistCalls += 1;
      throw new Error('disk full, or capturePage failed -- must never surface as a turn/run failure');
    },
  };

  const errors: string[] = [];
  const result = await startRun('reach the unreachable', DIGEST.url, (p) => {
    if (p.error) errors.push(p.error);
  }, deps);

  assert.equal(result, 'stuck', 'a throwing persistTurn must not change the run outcome');
  assert.equal(calls, MAX_TURNS, 'the loop must run its normal number of turns');
  assert.equal(persistCalls, MAX_TURNS, 'persistTurn is attempted every turn despite always throwing');
  assert.equal(errors.length, 0, 'a persistTurn failure must never surface as a turn error');
});

test("startRun's RunProgress carries one stable runId across every turn of the run", async () => {
  let calls = 0;
  const deps = baseDeps(async () => {
    calls += 1;
    return { type: 'click', ref: 'r1', value: `attempt-${calls}` } satisfies AgentAction;
  });

  const runIds: string[] = [];
  await startRun('reach the unreachable', DIGEST.url, (p) => {
    runIds.push(p.runId);
  }, deps);

  assert.equal(runIds.length, MAX_TURNS);
  assert.ok(runIds[0] && runIds[0].length > 0, 'runId must be a non-empty string');
  assert.ok(runIds.every((id) => id === runIds[0]), 'every progress event in one run must carry the same runId');
});

test('two separate startRun calls get two different runIds', async () => {
  const deps = baseDeps(async () => ({ type: 'done' }) satisfies AgentAction);

  let firstRunId: string | undefined;
  await startRun('a reachable goal', DIGEST.url, (p) => {
    firstRunId = p.runId;
  }, deps);

  let secondRunId: string | undefined;
  await startRun('a reachable goal', DIGEST.url, (p) => {
    secondRunId = p.runId;
  }, deps);

  assert.ok(firstRunId);
  assert.ok(secondRunId);
  assert.notEqual(firstRunId, secondRunId);
});

// ---------------------------------------------------------------------------
// Screenshot-assisted last-chance fallback (act-screenshot-privacy-heuristics).
// Every test above this point supplies deps with none of the three optional
// screenshot fields (checkScreenshotPermission/captureAnnotatedScreenshot/
// proposeActionWithScreenshot) via baseDeps(), and all still pass unchanged
// after this feature was added — proving the feature is a true no-op for any
// caller that doesn't opt in, exactly like the fake pattern buildDigest/
// proposeAction/executeAction already use.
// ---------------------------------------------------------------------------

test("a fake permission dependency returning false resolves 'stuck' with zero calls into capture or vision-propose", async () => {
  let permissionCalls = 0;
  let captureCalls = 0;
  let visionProposeCalls = 0;
  const deps: RunDeps = {
    ...baseDeps(async () => ({ type: 'stuck' }) satisfies AgentAction),
    checkScreenshotPermission: async () => {
      permissionCalls += 1;
      return false;
    },
    captureAnnotatedScreenshot: async () => {
      captureCalls += 1;
      return { base64: 'unused', labels: [] };
    },
    proposeActionWithScreenshot: async () => {
      visionProposeCalls += 1;
      return { type: 'done' } satisfies AgentAction;
    },
  };

  const result = await startRun('a reachable goal', DIGEST.url, () => {}, deps);

  assert.equal(result, 'stuck', 'denied permission must fall through to the pre-existing stuck outcome');
  assert.equal(permissionCalls, 1, 'the permission check itself must still run exactly once');
  assert.equal(captureCalls, 0, 'a denied permission must never reach the capture dependency');
  assert.equal(visionProposeCalls, 0, 'a denied permission must never reach the vision-propose dependency');
});

test('permission granted, capture and vision-propose both succeed: the fallback can turn a stuck run into done', async () => {
  let captureCalls = 0;
  let visionProposeCalls = 0;
  const deps: RunDeps = {
    ...baseDeps(async () => ({ type: 'stuck' }) satisfies AgentAction),
    checkScreenshotPermission: async () => true,
    captureAnnotatedScreenshot: async (_win, digest) => {
      captureCalls += 1;
      assert.equal(digest.url, DIGEST.url, 'capture should receive the same digest the run was working from');
      return { base64: 'ZmFrZQ==', labels: [{ label: 1, ref: 'r1' }] };
    },
    proposeActionWithScreenshot: async (_goal, _digest, _history, screenshot) => {
      visionProposeCalls += 1;
      assert.deepEqual(screenshot.labels, [{ label: 1, ref: 'r1' }], 'the exact capture result should reach vision-propose');
      return { type: 'done' } satisfies AgentAction;
    },
  };

  const result = await startRun('a reachable goal', DIGEST.url, () => {}, deps);

  assert.equal(result, 'done', 'a done answer from the screenshot-assisted turn should resolve the run');
  assert.equal(captureCalls, 1);
  assert.equal(visionProposeCalls, 1);
});

test('permission granted but capture comes back empty: falls through to stuck without ever calling vision-propose', async () => {
  let visionProposeCalls = 0;
  const deps: RunDeps = {
    ...baseDeps(async () => ({ type: 'stuck' }) satisfies AgentAction),
    checkScreenshotPermission: async () => true,
    captureAnnotatedScreenshot: async () => null, // e.g. capturePage returned empty, or verifyRedaction failed closed
    proposeActionWithScreenshot: async () => {
      visionProposeCalls += 1;
      return { type: 'done' } satisfies AgentAction;
    },
  };

  const result = await startRun('a reachable goal', DIGEST.url, () => {}, deps);

  assert.equal(result, 'stuck');
  assert.equal(visionProposeCalls, 0, 'no image means nothing to send to the vision-propose dependency');
});

// ---------------------------------------------------------------------------
// withTimeout: the generic race checkScreenshotPermission's own ceiling is
// built from (addons/assistant/main/electron/act-service.ts). Investigation, 2026-09-12: the real
// dialog.showMessageBox await had NO bound at all, so an unanswered prompt
// (or a window that never truly becomes key) hung the entire run, badge
// included, forever. Tested directly here with a tiny `ms` so this proves
// the actual timing mechanism without ever waiting out the real 30s
// SCREENSHOT_PERMISSION_TIMEOUT_MS ceiling used in production.
// ---------------------------------------------------------------------------

test('withTimeout resolves to the real value (not the fallback) when the promise wins the race', async () => {
  const result = await withTimeout(Promise.resolve('real'), 1000, 'fallback');
  assert.deepEqual(result, { value: 'real', timedOut: false });
});

test('withTimeout falls back to `fallback`, marked timedOut, once ms elapses with the promise still unresolved', async () => {
  const neverResolves = new Promise<string>(() => {});
  const start = Date.now();
  const result = await withTimeout(neverResolves, 20, 'fallback');
  assert.deepEqual(result, { value: 'fallback', timedOut: true });
  assert.ok(Date.now() - start < 1000, 'must not wait anywhere near a real production ceiling for a 20ms bound');
});

test('withTimeout treats a rejection like the pre-existing `.catch(() => false)` it replaces -- fallback, but NOT reported as a timeout', async () => {
  const result = await withTimeout(Promise.reject(new Error('boom')), 1000, 'fallback');
  assert.deepEqual(result, { value: 'fallback', timedOut: false });
});

// ---------------------------------------------------------------------------
// finishStuck's screenshot-consent path used to have silent-failure branches
// that returned 'stuck' with ZERO onProgress calls -- from the renderer's
// point of view, clicking "Allow" (or having the dialog itself hang) was
// indistinguishable from nothing happening at all (investigation, 2026-09-12).
// Every branch below must now emit exactly one onProgress event describing
// what actually happened.
// ---------------------------------------------------------------------------

test('permission denied (explicit false, answered quickly) reports a distinct "declined" reason, not silence', async () => {
  const progressEvents: RunProgress[] = [];
  const deps: RunDeps = {
    ...baseDeps(async () => ({ type: 'stuck' }) satisfies AgentAction),
    checkScreenshotPermission: async () => false,
    captureAnnotatedScreenshot: async () => ({ base64: 'unused', labels: [] }),
    proposeActionWithScreenshot: async () => ({ type: 'done' }) satisfies AgentAction,
  };

  const result = await startRun('a reachable goal', DIGEST.url, (p) => progressEvents.push(p), deps);

  assert.equal(result, 'stuck');
  const fallbackEvents = progressEvents.filter((p) => !p.action);
  assert.equal(fallbackEvents.length, 1, 'the denied fallback must emit exactly one onProgress event, not zero');
  assert.equal(fallbackEvents[0]!.error, 'Screenshot-assisted retry declined');
});

test('permission check that never resolves is bounded by screenshotPermissionTimeoutMs and reports a distinct "timed out" reason', async () => {
  const progressEvents: RunProgress[] = [];
  const deps: RunDeps = {
    ...baseDeps(async () => ({ type: 'stuck' }) satisfies AgentAction),
    checkScreenshotPermission: () => new Promise(() => {}), // never resolves -- the live hang this entry fixes
    captureAnnotatedScreenshot: async () => ({ base64: 'unused', labels: [] }),
    proposeActionWithScreenshot: async () => ({ type: 'done' }) satisfies AgentAction,
    screenshotPermissionTimeoutMs: 20, // proves the ceiling actually fires, without a real 30s wait
  };

  const start = Date.now();
  const result = await startRun('a reachable goal', DIGEST.url, (p) => progressEvents.push(p), deps);
  assert.ok(Date.now() - start < 2000, 'must resolve via the timeout, not hang for the test run duration');

  assert.equal(result, 'stuck');
  const fallbackEvents = progressEvents.filter((p) => !p.action);
  assert.equal(fallbackEvents.length, 1);
  assert.equal(
    fallbackEvents[0]!.error,
    'Screenshot-assisted retry timed out waiting for a response to the permission prompt',
  );
});

test('permission granted but capture returns null reports a distinct "could not capture" reason, not silence', async () => {
  const progressEvents: RunProgress[] = [];
  const deps: RunDeps = {
    ...baseDeps(async () => ({ type: 'stuck' }) satisfies AgentAction),
    checkScreenshotPermission: async () => true,
    captureAnnotatedScreenshot: async () => null,
    proposeActionWithScreenshot: async () => ({ type: 'done' }) satisfies AgentAction,
  };

  const result = await startRun('a reachable goal', DIGEST.url, (p) => progressEvents.push(p), deps);

  assert.equal(result, 'stuck');
  const fallbackEvents = progressEvents.filter((p) => !p.action);
  assert.equal(fallbackEvents.length, 1, 'the failed-capture fallback must emit exactly one onProgress event, not zero');
  assert.equal(fallbackEvents[0]!.error, 'Screenshot-assisted retry could not capture a usable screenshot');
});

test('the fallback also fires when the step cap is exhausted (not only when the model itself proposes stuck)', async () => {
  let calls = 0;
  let captureCalls = 0;
  const deps: RunDeps = {
    ...baseDeps(async () => {
      calls += 1;
      return { type: 'click', ref: `ghost-${calls}` } satisfies AgentAction; // never matches, never rejected as a repeat
    }),
    checkScreenshotPermission: async () => true,
    captureAnnotatedScreenshot: async () => {
      captureCalls += 1;
      return { base64: 'ZmFrZQ==', labels: [] };
    },
    proposeActionWithScreenshot: async () => ({ type: 'done' }) satisfies AgentAction,
  };

  const result = await startRun('reach the unreachable', DIGEST.url, () => {}, deps);

  assert.equal(result, 'done', 'even a cap-exhausted run gets its one bounded fallback attempt before returning stuck');
  assert.equal(calls, MAX_TURNS, 'the fallback must not consume any of the normal per-turn budget');
  assert.equal(captureCalls, 1, 'exactly one fallback attempt, never one per turn');
});

test('a fallback action that executes but is not "done" still resolves stuck (bounded to exactly one extra turn)', async () => {
  let executeCalls = 0;
  const deps: RunDeps = {
    ...baseDeps(async () => ({ type: 'stuck' }) satisfies AgentAction),
    executeAction: async () => {
      executeCalls += 1;
    },
    checkScreenshotPermission: async () => true,
    captureAnnotatedScreenshot: async () => ({ base64: 'ZmFrZQ==', labels: [{ label: 1, ref: 'r1' }] }),
    proposeActionWithScreenshot: async () => ({ type: 'click', ref: 'r1' }) satisfies AgentAction,
  };

  const result = await startRun('a reachable goal', DIGEST.url, () => {}, deps);

  assert.equal(result, 'stuck', 'a non-done fallback action still resolves stuck -- the retry is bounded to one turn, never a second loop');
  assert.equal(executeCalls, 1, 'the fallback action should still be executed through the normal executeAction dependency');
});

test('a rejected action is fed back as lastError on the next call', async () => {
  // Turn 1 (index 0): no prior error, click r1 executes. Turn 2 (index 1):
  // still no prior error (turn 1 succeeded), click r1 repeats and is
  // rejected by the loop guard. Turn 3 (index 2) is the first call that
  // should see that rejection as lastError.
  const seenErrors: Array<string | undefined> = [];
  const deps = baseDeps(async (_goal, _digest, _history, opts) => {
    seenErrors.push(opts?.lastError);
    return { type: 'click', ref: 'r1' } satisfies AgentAction;
  });

  await startRun('reach the unreachable', DIGEST.url, () => {}, deps);

  assert.equal(seenErrors[0], undefined, 'turn 1 has no prior error');
  assert.equal(seenErrors[1], undefined, 'turn 2 follows a successful turn 1, so still no prior error');
  assert.ok(
    seenErrors[2]?.includes('loop guard'),
    `expected turn 3 to carry turn 2's loop-guard rejection, got: ${seenErrors[2]}`,
  );
});

// ---------------------------------------------------------------------------
// front-page-live-browsing-view (plans/queue.yaml): acting on the user's own
// shared, visible <webview> instead of always opening a private hidden
// window, and human-originated interaction reaching the loop's own history.
// ---------------------------------------------------------------------------

test('startRun never calls destroy when openTarget reports a shared (visible, user-owned) target', async () => {
  let destroyCalls = 0;
  const deps: RunDeps = {
    ...baseDeps(async () => ({ type: 'done' }) satisfies AgentAction),
    openTarget: () => ({ webContents: FAKE_WEBCONTENTS, shared: true }),
    destroy: () => {
      destroyCalls += 1;
    },
  };

  const result = await startRun('a reachable goal', DIGEST.url, () => {}, deps);

  assert.equal(result, 'done');
  assert.equal(destroyCalls, 0, 'the shared/live WebContents must never be torn down by the acting loop');
});

test('startRun still calls destroy exactly once for its own, non-shared target (the pre-existing hidden-window behavior, unchanged)', async () => {
  let destroyCalls = 0;
  const deps: RunDeps = {
    ...baseDeps(async () => ({ type: 'done' }) satisfies AgentAction),
    destroy: () => {
      destroyCalls += 1;
    },
  };

  const result = await startRun('a reachable goal', DIGEST.url, () => {}, deps);

  assert.equal(result, 'done');
  assert.equal(destroyCalls, 1, 'a private, run-owned target is still torn down exactly as before this entry');
});

test("reportHumanAction pushes into the in-flight run's own history -- the very next proposeAction call sees it", async () => {
  const seenHistories: AgentAction[][] = [];
  let calls = 0;
  const deps = baseDeps(async (_goal, _digest, history) => {
    calls += 1;
    seenHistories.push([...history]);
    if (calls === 1) {
      // Simulates a human clicking something in the shared webview between
      // turn 1 and turn 2 -- electron/main.ts's 'guest:human-action' handler
      // is the real call site that would invoke this in production.
      reportHumanAction({ type: 'click', ref: 'human-clicked' });
      return { type: 'click', ref: 'r1' } satisfies AgentAction;
    }
    return { type: 'done' } satisfies AgentAction;
  });

  await startRun('a reachable goal', DIGEST.url, () => {}, deps);

  assert.equal(seenHistories[0]!.length, 0, 'turn 1 starts with an empty history');
  assert.equal(seenHistories[1]!.length, 2, "turn 2 sees both the human's action and turn 1's own agent action");
  assert.ok(
    seenHistories[1]!.some((a) => a.ref === 'human-clicked' && a.actor === 'human'),
    'turn 2 must see the human-originated action pushed mid-run, marked as human-originated',
  );
});

test("reportHumanAction also emits an onProgress event immediately, so the renderer's receipt log shows it without waiting for the model's next turn", async () => {
  const progressEvents: RunProgress[] = [];
  let calls = 0;
  const deps = baseDeps(async (_goal, _digest, history) => {
    calls += 1;
    if (calls === 1) {
      reportHumanAction({ type: 'fill', ref: 'human-field', value: 'hello' });
      return { type: 'click', ref: 'r1' } satisfies AgentAction;
    }
    return { type: 'done' } satisfies AgentAction;
  });

  await startRun('a reachable goal', DIGEST.url, (p) => progressEvents.push(p), deps);

  const humanEvents = progressEvents.filter((p) => p.action?.actor === 'human');
  assert.equal(humanEvents.length, 1, 'exactly one onProgress event for the one human action reported');
  assert.equal(humanEvents[0]!.action?.ref, 'human-field');
  assert.equal(humanEvents[0]!.action?.value, 'hello');
  assert.ok(humanEvents[0]!.runId, 'a real runId, not the empty-string fallback -- a run is genuinely in flight here');
  // Arrives strictly before the turn-1 onProgress event that follows it in
  // the loop (turn 1's own action is reported only after proposeAction
  // returns, which is where reportHumanAction was called from above) --
  // confirms this is a live, immediate signal, not something batched or
  // reordered to arrive alongside/after the model's own next turn.
  const humanIndex = progressEvents.indexOf(humanEvents[0]!);
  const turn1Index = progressEvents.findIndex((p) => p.action?.ref === 'r1');
  assert.ok(humanIndex < turn1Index, 'the human event is reported before turn 1 finishes, not batched alongside it');
});

test('reportHumanAction is a silent no-op when no run is in flight', () => {
  assert.doesNotThrow(() => reportHumanAction({ type: 'click', ref: 'nobody-listening' }));
});

test("reportHumanAction drops an action type outside click/fill/select/navigate -- untrusted IPC input, validated before it ever reaches history", async () => {
  const seenHistories: AgentAction[][] = [];
  let calls = 0;
  const deps = baseDeps(async (_goal, _digest, history) => {
    calls += 1;
    seenHistories.push([...history]);
    if (calls === 1) {
      reportHumanAction({ type: 'done' } as AgentAction); // not a human-reportable type
      return { type: 'click', ref: 'r1' } satisfies AgentAction;
    }
    return { type: 'done' } satisfies AgentAction;
  });

  await startRun('a reachable goal', DIGEST.url, () => {}, deps);

  assert.equal(
    seenHistories[1]!.length,
    1,
    "only the agent's own turn-1 action should be present -- the bogus 'done' report must be dropped",
  );
});

// ---------------------------------------------------------------------------
// Defect fix (audit 2026-09-11): handleHumanActionMessage is the actual
// electron/main.ts IPC-handler code path (`ipcMain.on('guest:human-action',
// (_e, action) => handleHumanActionMessage(_e.sender.id, action))`) --
// unlike reportHumanAction's own tests above (which call it directly and so
// can't see a missing/wrong sender check), these exercise the sender check
// itself: both `<LiveWebview>` instances (the visible panel and
// GoalFrontPage.tsx's hidden prefetch) carry the same preload and so can
// BOTH send 'guest:human-action' -- only the run's own stashed shared-target
// id may actually reach history.
// ---------------------------------------------------------------------------

test('handleHumanActionMessage drops an action from a sender that is NOT the run\'s own shared target', async () => {
  const SHARED_TARGET = { id: 42 } as unknown as import('electron').WebContents;
  const seenHistories: AgentAction[][] = [];
  let calls = 0;
  const deps: RunDeps = {
    ...baseDeps(async (_goal, _digest, history) => {
      calls += 1;
      seenHistories.push([...history]);
      if (calls === 1) {
        // A DIFFERENT WebContents id -- e.g. the hidden prefetch webview, or
        // an unrelated stale sender -- must never reach history, even though
        // the action itself is otherwise perfectly well-formed.
        handleHumanActionMessage(99, { type: 'click', ref: 'wrong-sender' });
        return { type: 'click', ref: 'r1' } satisfies AgentAction;
      }
      return { type: 'done' } satisfies AgentAction;
    }),
    openTarget: () => ({ webContents: SHARED_TARGET, shared: true }),
    destroy: () => {},
  };

  await startRun('a reachable goal', DIGEST.url, () => {}, deps);

  assert.ok(
    !seenHistories[1]!.some((a) => a.ref === 'wrong-sender'),
    "a mismatched sender's action must never reach the run's history",
  );
});

test("handleHumanActionMessage accepts an action from EXACTLY the run's own shared-target sender", async () => {
  const SHARED_TARGET = { id: 42 } as unknown as import('electron').WebContents;
  const seenHistories: AgentAction[][] = [];
  let calls = 0;
  const deps: RunDeps = {
    ...baseDeps(async (_goal, _digest, history) => {
      calls += 1;
      seenHistories.push([...history]);
      if (calls === 1) {
        handleHumanActionMessage(42, { type: 'click', ref: 'right-sender' });
        return { type: 'click', ref: 'r1' } satisfies AgentAction;
      }
      return { type: 'done' } satisfies AgentAction;
    }),
    openTarget: () => ({ webContents: SHARED_TARGET, shared: true }),
    destroy: () => {},
  };

  await startRun('a reachable goal', DIGEST.url, () => {}, deps);

  assert.ok(
    seenHistories[1]!.some((a) => a.ref === 'right-sender' && a.actor === 'human'),
    "the run's own shared-target sender must still reach history -- the sender check must not reject everyone",
  );
});

// ---------------------------------------------------------------------------
// act-ui-and-spec-pivot-rewrite (plans/queue.yaml): the three ways a run can
// end without the model saying "done" -- the model itself proposing "stuck",
// the hard step cap running out, and the overall deadline elapsing -- all
// resolved to the identical 'stuck' RunResult with no way to tell them
// apart, and the overall-timeout path never called onProgress at all. These
// tests exercise RunProgress's own stuckReason field (see act-service.ts),
// not the top-level RunResult, which deliberately stays 'stuck' for all
// three (client/src/bridge.ts's own mirror of that contract is unchanged).
// ---------------------------------------------------------------------------

test('the model itself proposing "stuck" tags its onProgress event stuckReason: \'model\'', async () => {
  const deps = baseDeps(async () => ({ type: 'stuck' }) satisfies AgentAction);

  const progressed: Array<{ stuckReason?: string }> = [];
  const result = await startRun('a reachable goal', DIGEST.url, (p) => progressed.push(p), deps);

  assert.equal(result, 'stuck');
  assert.equal(progressed.length, 1, 'the model says stuck on turn 1 -- no fallback deps supplied, so exactly one event');
  assert.equal(progressed[0]!.stuckReason, 'model');
});

test('the step cap running out tags the final turn\'s onProgress event stuckReason: \'cap\', not \'model\'', async () => {
  let calls = 0;
  const deps = baseDeps(async () => {
    calls += 1;
    return { type: 'click', ref: 'r1' } satisfies AgentAction;
  });

  const progressed: Array<{ turn: number; stuckReason?: string }> = [];
  const result = await startRun('reach the unreachable', DIGEST.url, (p) => progressed.push(p), deps);

  assert.equal(result, 'stuck');
  assert.equal(calls, MAX_TURNS);
  assert.equal(progressed.length, MAX_TURNS, 'exhausting the cap must not add any extra onProgress call beyond one per turn');
  assert.ok(
    progressed.slice(0, -1).every((p) => p.stuckReason === undefined),
    'only the very last turn may carry a stuckReason',
  );
  assert.equal(progressed[progressed.length - 1]!.stuckReason, 'cap', 'the step-cap-exhausted turn must be tagged \'cap\', distinct from \'model\'');
});

test('the overall timeout elapsing resolves stuck, calls onProgress at least once (it used to call it zero times), and tags stuckReason: \'timeout\'', async () => {
  let buildDigestCalls = 0;
  const deps: RunDeps = {
    ...baseDeps(async () => ({ type: 'click', ref: 'r1' }) satisfies AgentAction),
    buildDigest: async () => {
      buildDigestCalls += 1;
      return DIGEST;
    },
    // A deadline already in the past: the loop's very first `Date.now() >
    // deadline` check (before turn 1's buildDigest) is guaranteed true,
    // reproducing a real 60-second timeout deterministically and instantly.
    overallTimeoutMs: -1,
  };

  const progressed: Array<{ turn: number; stuckReason?: string }> = [];
  const result = await startRun('reach the unreachable', DIGEST.url, (p) => progressed.push(p), deps);

  assert.equal(result, 'stuck');
  assert.equal(buildDigestCalls, 0, 'the deadline is checked before the loop ever calls buildDigest for turn 1');
  assert.equal(progressed.length, 1, 'onProgress must fire at least once for a timed-out run -- it used to fire zero times');
  assert.equal(progressed[0]!.stuckReason, 'timeout', 'distinct from both \'model\' and \'cap\'');
});

test('model/cap/timeout stuckReason literals are pairwise distinct, not the same string three times', async () => {
  const modelDeps = baseDeps(async () => ({ type: 'stuck' }) satisfies AgentAction);
  let modelReason: string | undefined;
  await startRun('a reachable goal', DIGEST.url, (p) => { modelReason = p.stuckReason; }, modelDeps);

  const capDeps = baseDeps(async () => ({ type: 'click', ref: 'r1' }) satisfies AgentAction);
  let capReason: string | undefined;
  await startRun('reach the unreachable', DIGEST.url, (p) => { if (p.stuckReason) capReason = p.stuckReason; }, capDeps);

  const timeoutDeps: RunDeps = { ...baseDeps(async () => ({ type: 'click', ref: 'r1' }) satisfies AgentAction), overallTimeoutMs: -1 };
  let timeoutReason: string | undefined;
  await startRun('reach the unreachable', DIGEST.url, (p) => { timeoutReason = p.stuckReason; }, timeoutDeps);

  assert.equal(modelReason, 'model');
  assert.equal(capReason, 'cap');
  assert.equal(timeoutReason, 'timeout');
  assert.notEqual(modelReason, capReason);
  assert.notEqual(capReason, timeoutReason);
  assert.notEqual(modelReason, timeoutReason);
});

test('a "done" finish never carries a stuckReason', async () => {
  const deps = baseDeps(async () => ({ type: 'done' }) satisfies AgentAction);
  const progressed: Array<{ stuckReason?: string }> = [];
  const result = await startRun('a reachable goal', DIGEST.url, (p) => progressed.push(p), deps);

  assert.equal(result, 'done');
  assert.equal(progressed[0]!.stuckReason, undefined);
});

test('handleHumanActionMessage drops every sender when the run has no shared target at all (driving its own private, hidden window)', async () => {
  const seenHistories: AgentAction[][] = [];
  let calls = 0;
  // baseDeps' own openTarget reports `shared: false` -- no visible panel is
  // legitimately driving this run, so even a sender id that happens to
  // match the (non-shared) target's own id must still be rejected.
  const deps = baseDeps(async (_goal, _digest, history) => {
    calls += 1;
    seenHistories.push([...history]);
    if (calls === 1) {
      handleHumanActionMessage(1, { type: 'click', ref: 'no-shared-target' });
      return { type: 'click', ref: 'r1' } satisfies AgentAction;
    }
    return { type: 'done' } satisfies AgentAction;
  });

  await startRun('a reachable goal', DIGEST.url, () => {}, deps);

  assert.ok(
    !seenHistories[1]!.some((a) => a.ref === 'no-shared-target'),
    'a hidden-window (non-shared) run must accept no human-action sender at all',
  );
});

// A human's own fill in a password, card or one-time-code field: the preload marks it `secret`, and unless the run
// was started with allowSecrets the value the model (and the renderer's progress log) sees is withheld.
test('a human fill marked secret reaches history as [hidden] unless the run allows secrets', async () => {
  const SHARED_TARGET = { id: 7 } as unknown as import('electron').WebContents;
  for (const allowSecrets of [false, true]) {
    const seen: AgentAction[][] = [];
    let calls = 0;
    const deps: RunDeps = {
      ...baseDeps(async (_goal, _digest, history) => {
        calls += 1;
        seen.push([...history]);
        if (calls === 1) {
          handleHumanActionMessage(7, { type: 'fill', ref: 'pw', value: 'hunter2', actor: 'human', secret: true });
          handleHumanActionMessage(7, { type: 'fill', ref: 'user', value: 'joe', actor: 'human' });
        }
        return { type: 'done', value: 'ok' } satisfies AgentAction;
      }),
      openTarget: () => ({ webContents: SHARED_TARGET, shared: true }),
    };
    const progress: RunProgress[] = [];
    const result = await startRun('sign in', DIGEST.url, (p) => void progress.push(p), deps, undefined, { allowSecrets });
    assert.equal(result, 'done');
    const fills = progress.map((p) => p.action).filter((a) => a.actor === 'human');
    assert.equal(fills.length, 2);
    assert.equal(fills[1].value, 'joe', 'positive control: an ordinary fill keeps its value');
    assert.equal(fills[0].value, allowSecrets ? 'hunter2' : '[hidden]', `allowSecrets=${allowSecrets}`);
  }
});

// The digest the model sees: a field the page marks secret has its value withheld unless the run allows secrets.
test('a secret field in the digest reaches the model as [hidden] unless the run allows secrets', async () => {
  const secretDigest: ActionDigest = {
    ...DIGEST,
    elements: [
      ...DIGEST.elements,
      { ref: 'pw', role: 'textbox', name: 'Password', value: 'hunter2', visible: true, enabled: true, secret: true },
      { ref: 'user', role: 'textbox', name: 'Email', value: 'joe@example.com', visible: true, enabled: true },
    ],
  };
  for (const allowSecrets of [false, true]) {
    const seen: ActionDigest[] = [];
    const deps: RunDeps = {
      ...baseDeps(async (_goal, digest) => {
        seen.push(digest);
        return { type: 'done', value: 'ok' } satisfies AgentAction;
      }),
      buildDigest: async () => secretDigest,
    };
    assert.equal(await startRun('sign in', DIGEST.url, () => {}, deps, undefined, { allowSecrets }), 'done');
    const pw = seen[0].elements.find((e) => e.ref === 'pw')!;
    const user = seen[0].elements.find((e) => e.ref === 'user')!;
    assert.equal(user.value, 'joe@example.com', 'positive control: an ordinary field keeps its value');
    assert.equal(pw.value, allowSecrets ? 'hunter2' : '[hidden]', `allowSecrets=${allowSecrets}`);
  }
});

// A smaller model's "stuck" goes once to the fallback before the run gives up.
function modelDeps(propose: RunDeps['proposeAction'], active = 'claude-haiku-5-5'): RunDeps {
  return { ...baseDeps(propose), activeModel: () => active, fallbackModel: (m) => (m === 'claude-haiku-5-5' ? 'claude-sonnet-5-5' : null) };
}

test('stuck on Haiku retries the same turn on Sonnet once, and its answer stands and is recorded', async () => {
  const asked: (string | undefined)[] = [];
  const deps = modelDeps(async (_goal, _digest, _history, opts) => {
    asked.push(opts?.model);
    return opts?.model === 'claude-sonnet-5-5' ? ({ type: 'done', value: 'found it' } satisfies AgentAction) : ({ type: 'stuck' } satisfies AgentAction);
  });
  const progress: RunProgress[] = [];
  const result = await startRun('a reachable goal', DIGEST.url, (p) => void progress.push(p), deps);
  assert.equal(result, 'done');
  assert.deepEqual(asked, [undefined, 'claude-sonnet-5-5'], 'the configured model first, then the fallback on the same turn');
  assert.equal(progress.at(-1)!.model, 'claude-sonnet-5-5', 'the receipt says which model answered');
  assert.equal(progress.at(-1)!.turn, 1, 'the retry did not use up a turn');
});

test('a second stuck from the fallback is final: no third attempt', async () => {
  const asked: (string | undefined)[] = [];
  const deps = modelDeps(async (_goal, _digest, _history, opts) => {
    asked.push(opts?.model);
    return { type: 'stuck' } satisfies AgentAction;
  });
  const result = await startRun('reach the unreachable', DIGEST.url, () => {}, deps);
  assert.equal(result, 'stuck');
  assert.deepEqual(asked, [undefined, 'claude-sonnet-5-5']);
});

test('a model with no fallback is stuck at once, and a non-stuck answer is never retried', async () => {
  const asked: (string | undefined)[] = [];
  const stuckDeps = modelDeps(async (_g, _d, _h, opts) => {
    asked.push(opts?.model);
    return { type: 'stuck' } satisfies AgentAction;
  }, 'claude-sonnet-5-5');
  assert.equal(await startRun('reach the unreachable', DIGEST.url, () => {}, stuckDeps), 'stuck');
  assert.deepEqual(asked, [undefined], 'Sonnet has no fallback');

  asked.length = 0;
  const doneDeps = modelDeps(async (_g, _d, _h, opts) => {
    asked.push(opts?.model);
    return { type: 'done', value: 'ok' } satisfies AgentAction;
  });
  assert.equal(await startRun('a reachable goal', DIGEST.url, () => {}, doneDeps), 'done');
  assert.deepEqual(asked, [undefined]);
});

// ---------------------------------------------------------------------------
// A phone panel: the run drives a hidden desktop view, the panel follows its pages and is pointed at what the run
// works on.
// ---------------------------------------------------------------------------

/** Stand-ins for the panel (a visible guest) and the run's hidden driver; only what act-service reads. */
function phoneRun(overrides: Partial<RunDeps> = {}) {
  const PHONE = { id: 7, isDestroyed: () => false } as unknown as import('electron').WebContents;
  const DRIVER = { id: 8, isDestroyed: () => false } as unknown as import('electron').WebContents;
  const log = {
    navigated: [] as unknown[],
    executed: [] as unknown[],
    destroyed: [] as unknown[],
    followed: [] as Array<[unknown, unknown]>,
    stopped: 0,
    revealed: [] as Array<[unknown, string]>,
    focus: [] as PhoneFocusEvent[],
  };
  const deps: RunDeps = {
    ...baseDeps(async () => ({ type: 'done' }) satisfies AgentAction),
    openTarget: async () => ({ webContents: DRIVER, shared: false, phone: PHONE }),
    navigate: async (t) => {
      log.navigated.push(t);
    },
    executeAction: async (t) => {
      log.executed.push(t);
    },
    destroy: (t) => {
      log.destroyed.push(t);
    },
    followPhone: (driver, phone) => {
      log.followed.push([driver, phone]);
      return () => {
        log.stopped += 1;
      };
    },
    revealInPhone: async (phone, label) => {
      log.revealed.push([phone, label]);
      return label !== 'Hamburger';
    },
    emitFocus: (e) => log.focus.push(e),
    ...overrides,
  };
  return { deps, log, PHONE, DRIVER };
}
const settleFocus = () => new Promise((r) => setImmediate(r));

test('a run with a phone panel drives the hidden driver, follows with the panel, and destroys only the driver', async () => {
  let turn = 0;
  const sharedIdDuringRun: Array<number | null> = [];
  const { deps, log, PHONE, DRIVER } = phoneRun({
    proposeAction: async () => {
      turn += 1;
      sharedIdDuringRun.push(getActiveSharedTargetId());
      return turn === 1 ? ({ type: 'click', ref: 'r1' } satisfies AgentAction) : ({ type: 'done' } satisfies AgentAction);
    },
  });
  const result = await startRun('a goal', DIGEST.url, () => {}, deps);

  assert.equal(result, 'done');
  assert.deepEqual(log.navigated, [DRIVER], 'the first page loads in the driver, not the panel');
  assert.deepEqual(log.executed, [DRIVER], 'the click lands on the driver');
  assert.deepEqual(log.followed, [[DRIVER, PHONE]]);
  assert.equal(log.stopped, 1, 'the follow ends with the run');
  assert.deepEqual(log.destroyed, [DRIVER], 'the driver is destroyed and the panel never is');
  assert.deepEqual(sharedIdDuringRun, [7, 7], 'the panel stays the run\'s shared target, so its own navigations are not new panels');
  assert.equal(getActiveSharedTargetId(), null, 'and it is released at the end');
});

test('a human action from the panel still reaches the run\'s history, and one from the driver does not', async () => {
  const seen: AgentAction[][] = [];
  let calls = 0;
  const { deps } = phoneRun({
    proposeAction: async (_g, _d, history) => {
      calls += 1;
      seen.push([...history]);
      if (calls === 1) {
        handleHumanActionMessage(8, { type: 'click', ref: 'from-driver' });
        handleHumanActionMessage(7, { type: 'click', ref: 'from-panel' });
        return { type: 'click', ref: 'r1' } satisfies AgentAction;
      }
      return { type: 'done' } satisfies AgentAction;
    },
  });
  await startRun('a goal', DIGEST.url, () => {}, deps);
  assert.ok(seen[1]!.some((a) => a.ref === 'from-panel' && a.actor === 'human'));
  assert.ok(!seen[1]!.some((a) => a.ref === 'from-driver'));
});

test('the panel is pointed at the element each action worked on, and at the answer when the run is done', async () => {
  let turn = 0;
  const { deps, log, PHONE } = phoneRun({
    proposeAction: async () => {
      turn += 1;
      if (turn === 1) return { type: 'click', ref: 'r1' } satisfies AgentAction;
      if (turn === 2) return { type: 'read', value: 'Opening hours' } satisfies AgentAction;
      if (turn === 3) return { type: 'scroll', value: 'down' } satisfies AgentAction;
      return { type: 'done', value: '9am' } satisfies AgentAction;
    },
  });
  await startRun('a goal', DIGEST.url, () => {}, deps);
  await settleFocus();
  assert.deepEqual(log.revealed, [[PHONE, 'Somewhere'], [PHONE, 'Opening hours'], [PHONE, '9am']], 'scroll has nothing to point at');
});

test('a label the panel cannot show emits a notice naming the panel; a later match and the run\'s end clear it', async () => {
  const digest: ActionDigest = {
    ...DIGEST,
    elements: [
      { ref: 'r1', role: 'button', name: 'Hamburger', visible: true, enabled: true },
      { ref: 'r2', role: 'link', name: 'Pricing', visible: true, enabled: true },
    ],
  };
  let turn = 0;
  const { deps, log } = phoneRun({
    buildDigest: async () => digest,
    proposeAction: async () => {
      turn += 1;
      if (turn === 1) return { type: 'click', ref: 'r1' } satisfies AgentAction;
      if (turn === 2) return { type: 'click', ref: 'r2' } satisfies AgentAction;
      return { type: 'stuck' } satisfies AgentAction;
    },
  });
  await startRun('a goal', DIGEST.url, () => {}, deps);
  await settleFocus();
  assert.deepEqual(log.focus, [
    { webContentsId: 7, label: 'Hamburger' },
    { webContentsId: 7, label: null },
    { webContentsId: 7, label: null },
  ], 'a miss, then the match clears it, then the run\'s end clears it again');
});

test('an action that moved the page is not pointed at: the panel follows the whole new page', async () => {
  let url = 'https://example.com/a';
  let turn = 0;
  const { deps, log } = phoneRun({
    currentUrl: () => url,
    executeAction: async () => {
      url = 'https://example.com/b';
    },
    proposeAction: async () => {
      turn += 1;
      return turn === 1 ? ({ type: 'click', ref: 'r1' } satisfies AgentAction) : ({ type: 'stuck' } satisfies AgentAction);
    },
  });
  await startRun('a goal', DIGEST.url, () => {}, deps);
  await settleFocus();
  assert.deepEqual(log.revealed, []);
});

test('a run without a phone panel never follows, reveals or emits', async () => {
  const { deps, log } = phoneRun({ openTarget: () => ({ webContents: FAKE_WEBCONTENTS, shared: false }) });
  await startRun('a goal', DIGEST.url, () => {}, deps);
  assert.deepEqual([log.followed, log.revealed, log.focus], [[], [], []]);
});

test('a reveal still in flight when the run ends says nothing afterwards', async () => {
  let release!: (hit: boolean) => void;
  const { deps, log } = phoneRun({
    revealInPhone: () => new Promise<boolean>((r) => (release = r)),
    proposeAction: async () => ({ type: 'done', value: 'late answer' }) satisfies AgentAction,
  });
  await startRun('a goal', DIGEST.url, () => {}, deps);
  release(false);
  await settleFocus();
  assert.deepEqual(log.focus, [{ webContentsId: 7, label: null }], 'only the end-of-run clear');
});

test('persistTurn is told whether the run is in money mode, so a recording can be skipped', async () => {
  const seen: boolean[] = [];
  const make = (): RunDeps => ({
    ...baseDeps(async () => ({ type: 'stuck' }) satisfies AgentAction),
    persistTurn: async (_t, _r, _n, meta) => void seen.push(meta.moneyMode),
  });
  await startRun('look around', DIGEST.url, () => {}, make());
  assert.ok(seen.length > 0 && seen.every((m) => m === false), 'no money mode by default');
  seen.length = 0;
  await startRun('look around', DIGEST.url, () => {}, make(), undefined, { allowSecrets: true });
  assert.ok(seen.length > 0 && seen.every((m) => m === true), 'money mode is passed on');
});
