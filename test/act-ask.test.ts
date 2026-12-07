/** Asking and waiting: the one wait every card shares, the run's clock, and which answers the app window takes. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { askAndWait, RunClock } from '../main/electron/act-ask.js';
import { answerPause, windowAsker, type PauseEvent } from '../main/electron/act-step-pause.js';
import type { PausedAsk } from '../act/pause-ask.js';
import { ARM_MS, HOLD_MS, siteOffers, type SiteAsk } from '../act/site-step.js';
import type { StepAsk } from '../act/pay-step.js';

const pay: StepAsk = { kind: 'pay', control: 'Pay now', host: 'a.example', by: 'name' };
const move = (kind: SiteAsk['kind'] = 'move'): SiteAsk => ({ ask: 'site', kind, url: 'https://b.example/', host: 'b.example', site: 'b.example', current: 'a.example', read: [], offers: siteOffers(kind) });

test('an asker that never settles cannot hold the run: the time limit and Stop both end the wait with a stop', async () => {
  const never = (): Promise<never> => new Promise(() => {});
  const timed = await askAndWait(never, pay, new AbortController().signal, Date.now() + 30);
  assert.deepEqual({ answer: timed.answer, timedOut: timed.timedOut }, { answer: 'stop', timedOut: true });
  assert.ok(timed.waited >= 25);

  const stopper = new AbortController();
  const waiting = askAndWait(never, pay, stopper.signal, Date.now() + 60_000);
  stopper.abort();
  const stopped = await waiting;
  assert.deepEqual({ answer: stopped.answer, timedOut: stopped.timedOut }, { answer: 'stop', timedOut: false });

  const answered = await askAndWait(async () => 'continue', pay, new AbortController().signal, Date.now() + 60_000);
  assert.deepEqual({ answer: answered.answer, timedOut: answered.timedOut }, { answer: 'continue', timedOut: false }, 'control: an answer comes through');
  const threw = await askAndWait(async () => { throw new Error('window gone'); }, pay, new AbortController().signal, Date.now() + 60_000);
  assert.equal(threw.answer, 'stop');
});

test('the clock moves its deadline out by what a card waited, and never back', () => {
  const clock = new RunClock(1_000);
  clock.extend(250);
  clock.extend(-500);
  assert.equal(clock.deadline, 1_250);
});

test('a yes sooner than the card\'s arming time is refused, and one after it is taken; stopping and finishing it yourself need no wait', async () => {
  const sent: PauseEvent[] = [];
  let at = 10_000;
  const ask = windowAsker((e) => void sent.push(e), () => at);
  const first = ask(move(), new AbortController().signal);
  const id = sent.at(-1)!.id;
  assert.equal(answerPause(id, 'continue', at + ARM_MS - 1), false, 'too soon');
  assert.equal(answerPause(id, 'continue', at + ARM_MS), true);
  assert.equal(await first, 'continue');

  at = 20_000;
  const second = ask(move(), new AbortController().signal);
  assert.equal(answerPause(sent.at(-1)!.id, 'mine', at), true, 'no wait for an answer that takes no step');
  assert.equal(await second, 'mine');
  const third = ask(pay, new AbortController().signal);
  assert.equal(answerPause(sent.at(-1)!.id, 'stop', at), true);
  assert.equal(await third, 'stop');
});

test('an answer the card did not offer is refused, so a card cannot be answered with another card\'s answer', async () => {
  const sent: PauseEvent[] = [];
  const ask = windowAsker((e) => void sent.push(e), () => 0);
  const first = ask(move(), new AbortController().signal);
  const id = sent.at(-1)!.id;
  for (const answer of ['read', 'back', 'logins', 'yes', 7, undefined]) assert.equal(answerPause(id, answer, 99_999), false, String(answer));
  assert.equal(answerPause(id, 'stop', 99_999), true);
  await first;

  const itself = ask(move('itself'), new AbortController().signal);
  const itselfId = sent.at(-1)!.id;
  assert.equal(answerPause(itselfId, 'continue', 99_999), false, 'a landing card has no "go there"');
  assert.equal(answerPause(itselfId, 'read', 99_999), true);
  assert.equal(await itself, 'read');

  const paying = ask(pay as PausedAsk, new AbortController().signal);
  assert.equal(answerPause(sent.at(-1)!.id, 'logins', 99_999), false, 'the pay card offers its own three');
  answerPause(sent.at(-1)!.id, 'stop', 99_999);
  await paying;
});

test('a risky yes must also have been held: it is refused until the arming time and the hold have both passed, and an answer that takes no step is not held', async () => {
  const sent: PauseEvent[] = [];
  const ask = windowAsker((e) => void sent.push(e), () => 5_000);
  const held = ask({ ...move(), hold: true }, new AbortController().signal);
  const id = sent.at(-1)!.id;
  assert.equal(answerPause(id, 'continue', 5_000 + ARM_MS), false, 'armed, but not held long enough');
  assert.equal(answerPause(id, 'continue', 5_000 + ARM_MS + HOLD_MS - 1), false);
  assert.equal(answerPause(id, 'continue', 5_000 + ARM_MS + HOLD_MS), true);
  assert.equal(await held, 'continue');

  const logins = ask({ ...move(), offers: siteOffers('move', true, true) }, new AbortController().signal);
  const loginsId = sent.at(-1)!.id;
  assert.equal(answerPause(loginsId, 'logins', 5_000 + ARM_MS), false, 'the logins are held on every card');
  assert.equal(answerPause(loginsId, 'continue', 5_000 + ARM_MS), true, 'control: the plain yes on that card is a press');
  assert.equal(await logins, 'continue');

  const mine = ask({ ...move(), hold: true }, new AbortController().signal);
  assert.equal(answerPause(sent.at(-1)!.id, 'mine', 5_000), true);
  assert.equal(await mine, 'mine');
});
