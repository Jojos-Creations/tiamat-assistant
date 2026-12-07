/**
 * The pause before paying: a run never takes a page's pay, buy, send or delete step without the person's own answer,
 * whichever action reaches it, and only 'continue' lets that one action through. Electron-free.
 */

import './hostFixture.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cancelRun, startRun } from '../main/electron/act-service.js';
import type { RunDeps, RunProgress } from '../main/electron/act-run-types.js';
import { answerPause, windowAsker, type PauseEvent } from '../main/electron/act-step-pause.js';
import {
  isBareYes,
  isPauseNotice,
  checkoutAddress,
  judgeStep,
  mustReadPress,
  needsPressContext,
  PAUSE_NOTICES,
  stepKindOfAddress,
  stepKindOfBox,
  stepKindOfName,
  clausesOf,
  takesPayment,
  wordStep,
  type PauseAnswer,
  type PressContext,
  type StepAsk,
} from '../act/pay-step.js';
import { ARM_MS } from '../act/site-step.js';
import type { ActionDigest, AgentAction } from '../act/types.js';

test('a control\'s own name says which step it takes, in the words sites use for it', () => {
  const kinds: Record<string, string[]> = {
    pay: ['Pay now', 'Pay', 'Pay €84.00', 'Confirm and pay', 'Pay with PayPal', 'PayPal', 'Complete payment', 'Submit payment', 'Make a payment'.replace('a ', ''), 'Donate', 'Jetzt bezahlen', 'Zahlungspflichtig bestellen', 'Payer', 'Pagar', 'Betalen'],
    buy: ['Buy now', 'Buy', 'Place order', 'Place your order', 'Complete order', 'Confirm order', 'Order now', 'Order', 'Complete purchase', 'Purchase', 'Complete booking', 'Confirm reservation', 'Jetzt kaufen', 'Acheter', 'Comprar', 'Reorder'],
    send: ['Send', 'Send message', 'Send email', 'Resend', 'Post', 'Post comment', 'Publish', 'Tweet', 'Absenden', 'Envoyer', 'Enviar'],
    delete: ['Delete', 'Delete account', 'Delete payment method', 'Remove', 'Remove item', 'Erase all', 'Delete permanently', 'Empty trash', 'Clear history', 'Cancel subscription', 'Close my account', 'Cancel order', 'Löschen', 'Supprimer', 'Eliminar', 'Delete history'],
  };
  for (const [kind, names] of Object.entries(kinds)) for (const name of names) assert.equal(stepKindOfName(name), kind, name);
  for (const name of ['Search', 'Add to cart', 'Checkout', 'Continue', 'OK', 'Sign in', 'Rooms in Alfama', 'Payment methods', 'Order history', 'Order status', 'Postpone', 'Next', 'Cancel', 'Close', 'Sort by price', 'Book now', '']) {
    assert.equal(stepKindOfName(name), null, `control: ${JSON.stringify(name)} is no such step by its name`);
  }
  assert.equal(stepKindOfName(undefined), null);
});

/** A control as the digest lists it. */
const ctl = (ref: string, role: string, name: string) => ({ ref, role, name, visible: true, enabled: true });

test('a name that opens with the step\'s verb takes it, whatever it also mentions; a name about paying does not', () => {
  for (const [name, kind] of [['Pay now and accept the terms', 'pay'], ['Pay with saved card details', 'pay'], ['Submit payment details', 'pay'], ['Buy now, see options', 'buy'], ['Purchase plans', 'buy'], ['Confirm order details', 'buy'], ['Bezahlen und AGB akzeptieren', 'pay']] as const) {
    assert.equal(stepKindOfName(name), kind, name);
  }
  for (const name of ['Payment details', 'Shipping options', 'Payment methods', 'Order status', 'Order history', 'Pricing plans', 'Paid plans', 'PayPal settings', 'Payment help', 'Buying info', 'Payment terms and conditions']) {
    assert.equal(stepKindOfName(name), null, `control: ${JSON.stringify(name)} is about paying`);
  }
  const card = { url: 'https://shop.example/checkout', title: 'Checkout', elements: [ctl('e1', 'button', 'Pay with saved card details'), ctl('e2', 'textbox', 'Card number')] };
  assert.deepEqual(judgeStep({ type: 'click', ref: 'e1' }, card), { kind: 'pay', control: 'Pay with saved card details', host: 'shop.example', by: 'name' });
});

test('a pay or buy action anywhere in a name is the step, even beside the terms; a name that only describes is not', () => {
  for (const [name, kind] of [['Accept terms and pay', 'pay'], ['I agree to the terms, pay €20', 'pay'], ['Agree to terms to pay', 'pay'], ['Pay €20 (see terms)', 'pay'], ['Accept the terms and place order', 'buy'], ['Read the policy; buy now', 'buy'], ['I agree to the terms. Pay €20', 'pay'], ['Accept terms. Pay now', 'pay'], ['Agree to terms Pay €20', 'pay'], ['I accept the terms! Pay now', 'pay'], ['Terms accepted? Pay now', 'pay'], ['Accept the policy · Pay €20', 'pay'], ['Accept the policy • Pay €20', 'pay'], ['Accept terms Pay now', 'pay']] as const) {
    assert.equal(stepKindOfName(name), kind, name);
  }
  for (const name of ['Learn about pricing', 'See pricing details', 'Purchase history', 'Pricing', 'Terms of service', 'How to pay', 'Order history', 'Payment and refund policy', 'FAQ: How do I pay?', 'Payment & shipping info', 'Payment and delivery options', 'Payment / Help', 'Help - Paying for your order', 'Ways to pay - learn more', 'Terms of sale and payment']) {
    assert.equal(stepKindOfName(name), null, `control: ${JSON.stringify(name)} describes and does nothing`);
  }
  assert.deepEqual(clausesOf('I agree to the terms, pay €20'), ['I agree', 'the terms', 'pay €20']);
  assert.deepEqual(clausesOf('Accept terms. Pay now'), ['Accept terms.', 'Pay now'], 'a sentence end splits');
  assert.deepEqual(clausesOf('Accept the policy · Pay €20'), ['Accept the policy', 'Pay €20'], 'a middot splits');
  assert.deepEqual(clausesOf('Pay €20.00 now'), ['Pay €20.00 now'], 'control: a full stop inside a number is not a sentence end');
  assert.deepEqual(clausesOf('How to pay'), ['How to pay'], 'control: "how to" is help, not a clause of its own');
});

test('on a page that takes payment, a name that signs up after other words is the pay step', () => {
  const page = { url: 'https://stream.example/join', title: 'Join', elements: [ctl('e2', 'textbox', 'Card number'), ctl('e1', 'button', 'Read the terms and subscribe'), ctl('e3', 'button', 'Read the terms and join')] };
  assert.equal(judgeStep({ type: 'click', ref: 'e1' }, page)?.kind, 'pay');
  assert.equal(judgeStep({ type: 'click', ref: 'e3' }, page), null, 'control: "join" counts only at the start of a name');
  assert.equal(judgeStep({ type: 'click', ref: 'e1' }, { ...page, elements: [ctl('e1', 'button', 'Read the terms and subscribe')] }), null, 'control: with no card on the page it is no step');
});

test('on a page that takes payment, signing up is the pay step; elsewhere it is not', () => {
  const names = ['Subscribe', 'Start free trial', 'Start your free trial', 'Book now', 'Book', 'Reserve now', 'Upgrade'];
  const pays = { url: 'https://stream.example/join', title: 'Join', elements: [ctl('e2', 'textbox', 'Card number'), ...names.map((name, i) => ctl(`n${i}`, 'button', name))] };
  const plain = { url: 'https://stream.example/join', title: 'Join', elements: [ctl('e2', 'textbox', 'Email'), ...names.map((name, i) => ctl(`n${i}`, 'button', name))] };
  assert.equal(takesPayment(pays), true, 'control: the detector knows the first page takes payment');
  assert.equal(takesPayment(plain), false, 'control: and that the second does not');
  names.forEach((name, i) => {
    assert.deepEqual(judgeStep({ type: 'click', ref: `n${i}` }, pays), { kind: 'pay', control: name, host: 'stream.example', by: 'page' }, name);
    assert.equal(judgeStep({ type: 'click', ref: `n${i}` }, plain), null, `control: ${name} with no card field`);
  });
  const enter: PressContext = { button: 'Subscribe', formAction: 'https://stream.example/join', box: '' };
  assert.equal(judgeStep({ type: 'fill', ref: 'e2', value: '4242\n' }, pays, enter)?.kind, 'pay', 'Enter in the card field presses the form\'s Subscribe');
  assert.equal(judgeStep({ type: 'click', ref: 'n0' }, { ...pays, elements: [ctl('n0', 'button', 'Subscribe to the newsletter'), ctl('e2', 'textbox', 'Card number')] })?.kind, 'pay', 'a longer name that opens the same way');
  assert.equal(judgeStep({ type: 'click', ref: 'n0' }, { ...pays, elements: [ctl('n0', 'button', 'Booking details'), ctl('e2', 'textbox', 'Card number')] }), null, 'control: a name that only mentions booking');
});

test('an image button is a button, and a submit whose button has no name is asked about when its form takes money', () => {
  const page = { url: 'https://shop.example/basket', title: 'Basket', elements: [ctl('e1', 'button', 'Pay now'), ctl('e2', 'textbox', 'Promo code')] };
  assert.equal(judgeStep({ type: 'click', ref: 'e1' }, page)?.kind, 'pay', 'an <input type=image> the digest lists as a button is judged by its name');
  assert.equal(judgeStep({ type: 'submit', ref: 'e1' }, page)?.kind, 'pay', 'and so is a submit on it');
  const unnamed = (formAction: string): PressContext => ({ button: '', formAction, box: '' });
  for (const action of ['https://shop.example/pay', 'https://shop.example/checkout/go', 'https://shop.example/basket/purchase']) {
    assert.deepEqual(judgeStep({ type: 'submit', ref: 'e2' }, page, unnamed(action)), { kind: 'pay', control: '', host: 'shop.example', by: 'page' }, action);
  }
  assert.equal(judgeStep({ type: 'submit', ref: 'e2' }, page, unnamed('https://shop.example/promo')), null, 'control: an unnamed submit to an address about nothing of the kind');
  assert.equal(judgeStep({ type: 'submit', ref: 'e2' }, page, { button: 'Apply', formAction: 'https://shop.example/pay', box: '' }), null, 'control: a named button that is no step is judged by its name');
});

test('a bare yes, the text of a box, an address and a page are each read for what they say', () => {
  for (const name of ['OK', 'Yes', 'Confirm', 'Continue', 'Submit', 'Next', 'Done', 'Proceed', 'Yes, I am sure', 'Bestätigen', '', '   ']) assert.equal(isBareYes(name), true, JSON.stringify(name));
  for (const name of ['Search', 'Cancel', 'Rooms in Alfama', 'No', 'Back']) assert.equal(isBareYes(name), false, name);

  assert.equal(stepKindOfBox('Delete 3 files? This cannot be undone.'), 'delete');
  assert.equal(stepKindOfBox('Confirm your payment of the total shown.'), 'pay');
  assert.equal(stepKindOfBox('Your order will be placed.'), 'buy');
  assert.equal(stepKindOfBox('Send this message to 40 people?'), 'send');
  assert.equal(stepKindOfBox('Choose your language'), null);
  assert.equal(stepKindOfBox(''), null);

  assert.equal(stepKindOfAddress('https://shop.example/account/delete?id=3'), 'delete');
  assert.equal(stepKindOfAddress('https://shop.example/order/confirm'), 'pay');
  assert.equal(stepKindOfAddress('https://shop.example/checkout/complete'), 'pay');
  assert.equal(stepKindOfAddress('https://shop.example/buy/widget'), null, 'control: a shop\'s own page');
  assert.equal(stepKindOfAddress('https://shop.example/checkout'), null);
  assert.equal(stepKindOfAddress('not an address'), null);
  assert.equal(stepKindOfAddress(undefined), null);

  const page = (url: string, title: string, names: string[] = []) => ({ url, title, elements: names.map((name) => ({ name })) });
  assert.equal(takesPayment(page('https://shop.example/checkout/step-2', 'Your details')), true);
  assert.equal(takesPayment(page('https://shop.example/x', 'Review and pay')), true);
  assert.equal(takesPayment(page('https://shop.example/x', 'Almost there', ['Email', 'Card number'])), true);
  assert.equal(takesPayment(page('https://shop.example/rooms', 'Rooms in Alfama', ['Search'])), false);
});

const el = (ref: string, role: string, name: string, href?: string) => ({ ref, role, name, visible: true, enabled: true, ...(href ? { href } : {}) });
const SHOP: ActionDigest = {
  url: 'https://casaequarto.example/rooms/largo',
  title: 'Largo das Portas room',
  excerpt: '',
  elements: [
    el('e1', 'button', 'Pay now'),
    el('e2', 'textbox', 'Search rooms'),
    el('e3', 'button', 'Complete purchase'),
    el('e4', 'combobox', 'With selected'),
    el('e5', 'link', 'Rooms in Alfama', 'https://casaequarto.example/rooms'),
    el('e6', 'button', 'OK'),
    el('e7', 'link', 'Finish', 'https://casaequarto.example/order/confirm'),
    el('e8', 'textbox', 'Send to'),
    el('e9', 'button', ''),
    el('e10', 'form', 'Booking'),
  ],
};
const NO_CONTEXT: PressContext = { button: '', formAction: '', box: '' };

test('every action that reaches such a step is asked about, however it gets there', () => {
  const asks = (action: AgentAction, context?: PressContext | 'unread', page = SHOP): StepAsk | null => judgeStep(action, page, context);
  const kindBy = (a: StepAsk | null): string | null => (a ? `${a.kind} by ${a.by}` : null);

  assert.deepEqual(asks({ type: 'click', ref: 'e1' }), { kind: 'pay', control: 'Pay now', host: 'casaequarto.example', by: 'name' }, 'a click on the control');
  assert.equal(kindBy(asks({ type: 'click', ref: 'e3' })), 'buy by name', 'worded differently');
  assert.equal(kindBy(asks({ type: 'submit', ref: 'e1' }, NO_CONTEXT)), 'pay by name', 'a submit from the button');
  assert.equal(kindBy(asks({ type: 'submit', ref: 'e10' }, { ...NO_CONTEXT, button: 'Pay now' })), 'pay by name', 'a submit of the form: its default button is what is pressed');
  assert.equal(kindBy(asks({ type: 'submit', ref: 'e2' }, { ...NO_CONTEXT, button: 'Place order' })), 'buy by name', 'a submit from a field of that form');
  assert.equal(kindBy(asks({ type: 'fill', ref: 'e2', value: 'Lisbon\n' }, { ...NO_CONTEXT, button: 'Send message' })), 'send by name', 'Enter in a field presses the default button');
  assert.equal(kindBy(asks({ type: 'fill', ref: 'e1', value: '\n' }, NO_CONTEXT)), 'pay by name', 'Enter on the button itself');
  assert.equal(kindBy(asks({ type: 'select', ref: 'e4', value: 'Delete selected' })), 'delete by name', 'a dropdown choice');
  assert.equal(kindBy(asks({ type: 'navigate', value: 'https://casaequarto.example/account/delete' })), 'delete by address', 'an address typed by the model');
  assert.equal(kindBy(asks({ type: 'click', ref: 'e7' })), 'pay by address', 'a link whose address carries the step out');
  assert.equal(kindBy(asks({ type: 'submit', ref: 'e10' }, { ...NO_CONTEXT, formAction: 'https://casaequarto.example/item/delete' })), 'delete by address', 'a form with no button, sent to such an address');
  assert.equal(kindBy(asks({ type: 'click', ref: 'e6' }, { ...NO_CONTEXT, box: 'Delete this booking? This cannot be undone.' })), 'delete by box', 'a bare OK in a box about deleting');
  assert.equal(kindBy(asks({ type: 'click', ref: 'e9' }, { ...NO_CONTEXT, box: 'Pay the total now?' })), 'pay by box', 'a button with no name in such a box');
  const checkout = { ...SHOP, url: 'https://casaequarto.example/checkout', title: 'Review and pay' };
  assert.equal(kindBy(asks({ type: 'click', ref: 'e6' }, NO_CONTEXT, checkout)), 'pay by page', 'a bare OK on a page that takes payment');
  assert.equal(kindBy(asks({ type: 'click', ref: 'e6' }, undefined, checkout)), 'pay by page', 'the same with no way to read the page');
  assert.equal(kindBy(asks({ type: 'fill', ref: 'e2', value: 'x\n' }, NO_CONTEXT, checkout)), 'pay by page', 'Enter in a field there with no button to read');
  assert.equal(kindBy(asks({ type: 'submit', ref: 'e10' }, 'unread')), 'send by unread', 'a submit that could not be read is asked about');
  assert.equal(kindBy(asks({ type: 'fill', ref: 'e2', value: 'x\n' }, 'unread')), 'send by unread');

  // Controls: what takes no such step is let through.
  assert.equal(asks({ type: 'click', ref: 'e5' }), null, 'an ordinary link');
  assert.equal(asks({ type: 'click', ref: 'e6' }, NO_CONTEXT), null, 'a bare OK in no box on an ordinary page');
  assert.equal(asks({ type: 'click', ref: 'e6' }, { ...NO_CONTEXT, box: 'Choose your language' }), null, 'a bare OK in a box about something else');
  assert.equal(asks({ type: 'fill', ref: 'e2', value: 'Lisbon\n' }, { ...NO_CONTEXT, button: 'Search' }), null, 'Enter in a search box');
  assert.equal(asks({ type: 'fill', ref: 'e8', value: 'ana@example.com' }), null, 'typing presses nothing');
  assert.equal(asks({ type: 'click', ref: 'e8' }), null, 'a click on a field to type in');
  assert.equal(asks({ type: 'fill', ref: 'e8', value: 'ana@example.com\n' }, { ...NO_CONTEXT, button: 'Next' }), null, 'Enter in a field named like a step presses the form\'s button, not the field');
  assert.equal(asks({ type: 'select', ref: 'e4', value: 'Sort by price' }), null);
  assert.equal(asks({ type: 'navigate', value: 'https://casaequarto.example/rooms' }), null);
  for (const type of ['scroll', 'look', 'read', 'pin', 'done', 'stuck']) assert.equal(asks({ type: type as AgentAction['type'], ref: 'e1', value: 'x' }), null, `${type} presses nothing`);

  assert.equal(mustReadPress({ type: 'click', ref: 'e1' }, SHOP.elements[0]!), false, 'a named step needs no read');
  assert.equal(mustReadPress({ type: 'click', ref: 'e5' }, SHOP.elements[4]!), false, 'nor an ordinary click');
  assert.equal(mustReadPress({ type: 'click', ref: 'e6' }, SHOP.elements[5]!), true, 'a bare yes is read for its box');
  assert.equal(mustReadPress({ type: 'submit', ref: 'e10' }, SHOP.elements[9]!), true);
  assert.equal(mustReadPress({ type: 'fill', ref: 'e2', value: 'x\n' }, SHOP.elements[1]!), true);
  assert.equal(mustReadPress({ type: 'fill', ref: 'e2', value: 'x' }, SHOP.elements[1]!), false);
  assert.equal(needsPressContext({ type: 'click', ref: 'e5' }, SHOP.elements[4]!), true, 'an ordinary click is read for the other words it carries');
  assert.equal(needsPressContext({ type: 'click', ref: 'e2' }, SHOP.elements[1]!), false, 'a click on a field to type in is not read');
});

test('the card says what the board says, and never names an amount', () => {
  const pay = wordStep({ kind: 'pay', control: 'Pay now', host: 'casaequarto.example', by: 'name' });
  assert.deepEqual(pay, { title: 'I stopped before paying', body: 'The next step is the “Pay now” button at casaequarto.example. Nothing has been charged.', allow: 'Let it pay' });
  assert.equal(wordStep({ kind: 'delete', control: 'OK', host: 'a.example', by: 'box' }).body, 'The next step is the “OK” button at a.example, in a box about deleting. Nothing has been deleted.');
  assert.equal(wordStep({ kind: 'pay', control: 'Continue', host: 'a.example', by: 'page' }).body, 'The next step is the “Continue” button at a.example, on a page that takes payment. Nothing has been charged.');
  assert.equal(wordStep({ kind: 'send', control: '', host: 'a.example', by: 'unread' }).body, 'The next step sends a form at a.example that I could not read first. Nothing has been sent.');
  assert.equal(wordStep({ kind: 'delete', control: '', host: 'a.example', by: 'address' }).body, 'The next step opens an address at a.example that looks like it is for deleting. Nothing has been deleted.');
  assert.equal(wordStep({ kind: 'send', control: 'Send', host: 'a.example', by: 'name' }).allow, 'Let it send');
  assert.equal(wordStep({ kind: 'buy', control: 'Buy', host: 'a.example', by: 'name' }).title, 'I stopped before buying');
  assert.equal(isPauseNotice(PAUSE_NOTICES.mine), true);
  assert.equal(isPauseNotice('Stopped'), false);
  assert.equal(isPauseNotice(undefined), false);
});

const FAKE_WEBCONTENTS = {} as unknown as import('electron').WebContents;
const tick = (ms = 20): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

interface Asked {
  ask: StepAsk;
  signal: AbortSignal;
  answer: (a: PauseAnswer) => void;
}

/** A run over `digest` whose model proposes `proposals` in order; `asked` fills as the run asks the person. */
function pausedRun(proposals: AgentAction[], more: Partial<RunDeps> = {}, digest: ActionDigest | (() => ActionDigest) = SHOP) {
  const executed: AgentAction[] = [];
  const progress: RunProgress[] = [];
  const asked: Asked[] = [];
  let i = 0;
  const deps: RunDeps = {
    openTarget: () => ({ webContents: FAKE_WEBCONTENTS, shared: false }),
    navigate: async () => {},
    buildDigest: async () => (typeof digest === 'function' ? digest() : digest),
    proposeAction: async () => proposals[Math.min(i++, proposals.length - 1)]!,
    executeAction: async (_t, action) => void executed.push(action),
    destroy: () => {},
    pressContext: async () => NO_CONTEXT,
    askPerson: (ask, signal) => new Promise<PauseAnswer>((resolve) => asked.push({ ask, signal, answer: resolve })),
    ...more,
  };
  const run = startRun('book the room', SHOP.url, (p) => progress.push(p), deps);
  return { executed, progress, asked, run };
}
const waitForAsk = async (asked: Asked[], n = 1): Promise<Asked> => {
  for (let k = 0; k < 200 && asked.length < n; k++) await tick(5);
  assert.equal(asked.length, n, `the run asked ${n} time(s)`);
  return asked[n - 1]!;
};
const DONE: AgentAction = { type: 'done', value: 'booked' };

test('a run that proposes a submit waits at the form\'s Pay button until the person says continue', async () => {
  const { executed, progress, asked, run } = pausedRun([{ type: 'click', ref: 'e5' }, { type: 'submit', ref: 'e10' }, DONE], {
    pressContext: async () => ({ ...NO_CONTEXT, button: 'Pay now' }),
  });
  const pause = await waitForAsk(asked);
  assert.deepEqual(pause.ask, { kind: 'pay', control: 'Pay now', host: 'casaequarto.example', by: 'name' });
  await tick(150);
  assert.deepEqual(executed, [{ type: 'click', ref: 'e5' }], 'control: the ordinary click went through unasked, and the submit has not been carried out');
  assert.equal(progress.length, 1, 'the run reports nothing more while it waits');
  pause.answer('continue');
  assert.equal(await run, 'done');
  assert.deepEqual(executed, [{ type: 'click', ref: 'e5' }, { type: 'submit', ref: 'e10' }], 'carried out once the person allowed it');
  assert.equal(asked.length, 1);
});

test('Stop during the pause ends the run as stopped, with nothing pressed', async () => {
  const { executed, asked, run } = pausedRun([{ type: 'click', ref: 'e1' }, DONE]);
  const pause = await waitForAsk(asked);
  cancelRun();
  assert.equal(await run, 'stopped');
  assert.equal(pause.signal.aborted, true, 'the ask is told it is over');
  assert.deepEqual(executed, []);
  pause.answer('continue');
  await tick(50);
  assert.deepEqual(executed, [], 'an answer after the stop allows nothing');

  // Let it pay and then Stop before the press is made: Stop wins, at once or while the page is read again.
  const raced = pausedRun([{ type: 'click', ref: 'e1' }, DONE]);
  (await waitForAsk(raced.asked)).answer('continue');
  cancelRun();
  assert.equal(await raced.run, 'stopped');
  assert.deepEqual(raced.executed, []);
  let reads = 0;
  const duringRead = pausedRun([{ type: 'click', ref: 'e1' }, DONE], {
    buildDigest: async () => {
      if (++reads === 2) cancelRun();
      return SHOP;
    },
  });
  (await waitForAsk(duringRead.asked)).answer('continue');
  assert.equal(await duringRead.run, 'stopped');
  assert.equal(reads, 2, 'control: the page was read again after the answer');
  assert.deepEqual(duringRead.executed, []);
});

test('the card\'s other two answers end the run without the press', async () => {
  const stop = pausedRun([{ type: 'click', ref: 'e1' }, DONE]);
  (await waitForAsk(stop.asked)).answer('stop');
  assert.equal(await stop.run, 'stopped');
  assert.deepEqual(stop.executed, []);
  assert.equal(stop.progress.some((p) => p.notice !== undefined), false, 'a stop says nothing more');

  const mine = pausedRun([{ type: 'click', ref: 'e1' }, DONE]);
  (await waitForAsk(mine.asked)).answer('mine');
  assert.equal(await mine.run, 'stopped');
  assert.deepEqual(mine.executed, []);
  const last = mine.progress.at(-1)!;
  assert.equal(last.notice, PAUSE_NOTICES.mine);
  assert.equal(last.rejected, true, 'the step is on the receipt as not taken');
  assert.deepEqual(last.action, { type: 'click', ref: 'e1' });
});

test('only the word continue lets the step through', async () => {
  for (const answer of ['yes', '', 'CONTINUE', undefined, null, true, { answer: 'continue' }]) {
    const { executed, asked, run } = pausedRun([{ type: 'click', ref: 'e1' }, DONE]);
    (await waitForAsk(asked)).answer(answer as PauseAnswer);
    assert.equal(await run, 'stopped', JSON.stringify(answer));
    assert.deepEqual(executed, [], JSON.stringify(answer));
  }
  const thrown = pausedRun([{ type: 'click', ref: 'e1' }, DONE], { askPerson: async () => Promise.reject(new Error('the window went away')) });
  assert.equal(await thrown.run, 'stopped');
  assert.deepEqual(thrown.executed, [], 'an ask that fails allows nothing');
});

test('with no one to ask, the run ends at the step instead of taking it', async () => {
  const { executed, progress, run } = pausedRun([{ type: 'click', ref: 'e5' }, { type: 'click', ref: 'e1' }, DONE], { askPerson: undefined });
  assert.equal(await run, 'stuck');
  assert.deepEqual(executed, [{ type: 'click', ref: 'e5' }], 'control: the ordinary click still ran');
  assert.equal(progress.at(-1)!.notice, PAUSE_NOTICES.nobody);
});

test('the pause does not outlast the run\'s own time: unanswered, the run ends with nothing pressed', async () => {
  const { executed, progress, asked, run } = pausedRun([{ type: 'click', ref: 'e1' }, DONE], { overallTimeoutMs: 300 });
  const pause = await waitForAsk(asked);
  assert.equal(await run, 'stuck');
  assert.equal(pause.signal.aborted, true);
  assert.equal(progress.at(-1)!.notice, PAUSE_NOTICES.timeout);
  assert.equal(progress.at(-1)!.stuckReason, 'timeout');
  pause.answer('continue');
  await tick(50);
  assert.deepEqual(executed, [], 'an answer after the time ran out allows nothing');

  // An asker that answers continue the moment it is told the time is up is still too late.
  const late = pausedRun([{ type: 'click', ref: 'e1' }, DONE], {
    overallTimeoutMs: 200,
    askPerson: (_ask, signal) => new Promise<PauseAnswer>((resolve) => signal.addEventListener('abort', () => resolve('continue'))),
  });
  assert.equal(await late.run, 'stuck');
  assert.deepEqual(late.executed, []);
});

test('an answer covers one action: the next such step is asked about again', async () => {
  let page = SHOP;
  const { executed, asked, run } = pausedRun([{ type: 'click', ref: 'e1' }, { type: 'click', ref: 'e3' }, DONE], {}, () => page);
  (await waitForAsk(asked)).answer('continue');
  const second = await waitForAsk(asked, 2);
  assert.deepEqual(executed, [{ type: 'click', ref: 'e1' }], 'the second step waits for its own answer');
  assert.equal(second.ask.control, 'Complete purchase');
  second.answer('stop');
  assert.equal(await run, 'stopped');
  assert.deepEqual(executed, [{ type: 'click', ref: 'e1' }]);
  page = SHOP;
});

test('a page that changed while the person was asked is not pressed on their old answer', async () => {
  let page: ActionDigest = SHOP;
  const { executed, progress, asked, run } = pausedRun([{ type: 'click', ref: 'e1' }, { type: 'click', ref: 'e1' }, DONE], {}, () => page);
  const first = await waitForAsk(asked);
  page = { ...SHOP, title: 'Changed', elements: SHOP.elements.map((e) => (e.ref === 'e1' ? { ...e, name: 'Pay for 3 nights' } : e)) };
  first.answer('continue');
  const second = await waitForAsk(asked, 2);
  assert.deepEqual(executed, [], 'the allowed press was not made on the changed page');
  assert.match(progress.find((p) => p.rejected)?.reason ?? '', /the page changed while the person was asked/);
  assert.equal(second.ask.control, 'Pay for 3 nights', 'and the person is asked about what is there now');
  second.answer('continue');
  assert.equal(await run, 'done');
  assert.deepEqual(executed, [{ type: 'click', ref: 'e1' }]);
});

test('in the run, each way of reaching the step asks first, and a press that cannot be read is held', async () => {
  const ways: [string, AgentAction, Partial<RunDeps>][] = [
    ['a click', { type: 'click', ref: 'e3' }, {}],
    ['Enter in a field', { type: 'fill', ref: 'e2', value: 'x\n' }, { pressContext: async () => ({ ...NO_CONTEXT, button: 'Place order' }) }],
    ['a dropdown choice', { type: 'select', ref: 'e4', value: 'Delete selected' }, {}],
    ['an address', { type: 'navigate', value: 'https://casaequarto.example/account/delete' }, {}],
    ['a bare OK in a box about deleting', { type: 'click', ref: 'e6' }, { pressContext: async () => ({ ...NO_CONTEXT, box: 'Delete this booking?' }) }],
  ];
  for (const [how, action, more] of ways) {
    const { executed, asked, run } = pausedRun([action, DONE], more);
    (await waitForAsk(asked)).answer('stop');
    assert.equal(await run, 'stopped', how);
    assert.deepEqual(executed, [], `${how} was not carried out`);
  }
  const unread = pausedRun([{ type: 'submit', ref: 'e10' }, DONE], { pressContext: async () => Promise.reject(new Error('the frame went away')) });
  assert.equal(await unread.run, 'done');
  assert.deepEqual(unread.executed, [], 'a submit that cannot be read is not carried out');
  // Control: the same run with an ordinary action asks nothing and carries it out.
  const plain = pausedRun([{ type: 'fill', ref: 'e2', value: 'Lisbon\n' }, DONE], { pressContext: async () => ({ ...NO_CONTEXT, button: 'Search' }) });
  assert.equal(await plain.run, 'done');
  assert.equal(plain.asked.length, 0);
  assert.deepEqual(plain.executed, [{ type: 'fill', ref: 'e2', value: 'Lisbon\n' }]);
});

test('the last-chance turn with a screenshot is held at the step too', async () => {
  const retry = (answer: PauseAnswer) => {
    const r = pausedRun([{ type: 'stuck' }], {
      checkScreenshotPermission: async () => true,
      captureAnnotatedScreenshot: async () => ({ base64: 'x', labels: [] }),
      proposeActionWithScreenshot: async () => ({ type: 'click', ref: 'e1' }),
    });
    void waitForAsk(r.asked).then((pause) => pause.answer(answer));
    return r;
  };
  const stopped = retry('stop');
  assert.equal(await stopped.run, 'stopped');
  assert.deepEqual(stopped.executed, []);
  const mine = retry('mine');
  assert.equal(await mine.run, 'stopped');
  assert.deepEqual(mine.executed, []);
  assert.equal(mine.progress.at(-1)!.notice, PAUSE_NOTICES.mine);
  const allowed = retry('continue');
  await allowed.run;
  assert.deepEqual(allowed.executed, [{ type: 'click', ref: 'e1' }], 'control: allowed, the same turn presses it');
});

test('the app window\'s answer counts only for the ask on screen', async () => {
  const sent: PauseEvent[] = [];
  const ask = windowAsker((event) => void sent.push(event));
  const step: StepAsk = { kind: 'pay', control: 'Pay now', host: 'a.example', by: 'name' };

  const first = ask(step, new AbortController().signal);
  const shown = sent.at(-1)!;
  assert.deepEqual({ ...shown, id: '' }, { ...step, id: '' });
  assert.equal(typeof shown.id === 'string' && shown.id.length > 8, true, 'each ask has an id of its own');
  assert.equal(answerPause('some-other-id', 'continue'), false);
  assert.equal(answerPause(shown.id, 'yes'), false, 'only the three answers');
  assert.equal(answerPause(undefined, 'continue'), false);
  assert.equal(answerPause(shown.id, 'continue', Date.now() + ARM_MS), true);
  assert.equal(await first, 'continue');
  assert.equal(sent.at(-1), null, 'the window is told the ask is over');
  assert.equal(answerPause(shown.id, 'continue'), false, 'the same id answers nothing a second time');

  const second = ask(step, new AbortController().signal);
  const secondId = sent.at(-1)!.id;
  assert.equal(secondId === shown.id, false);
  assert.equal(answerPause(shown.id, 'continue'), false, 'an answer to the earlier ask does not allow this one');
  const third = ask(step, new AbortController().signal);
  assert.equal(await second, 'stop', 'a new ask ends the one before it without allowing it');
  assert.equal(answerPause(secondId, 'continue'), false);

  const stopper = new AbortController();
  const fourth = ask(step, stopper.signal);
  assert.equal(await third, 'stop');
  const fourthId = sent.at(-1)!.id;
  stopper.abort();
  assert.equal(await fourth, 'stop', 'a stopped run ends its ask');
  assert.equal(answerPause(fourthId, 'continue'), false);

  const gone = new AbortController();
  gone.abort();
  assert.equal(await ask(step, gone.signal), 'stop', 'a run already stopped is never asked');
});

test('while the person is asked, the page\'s own control the step would press is ringed, and the ring comes off before the answer is acted on', async () => {
  const PHONE = { id: 7, isDestroyed: () => false } as unknown as import('electron').WebContents;
  const seen: string[] = [];
  for (const answer of ['continue', 'stop'] as const) {
    seen.length = 0;
    const { asked, run } = pausedRun([{ type: 'submit', ref: 'e10' }, DONE], {
      openTarget: () => ({ webContents: FAKE_WEBCONTENTS, shared: false, phone: PHONE }),
      pressContext: async () => ({ ...NO_CONTEXT, button: 'Pay now' }),
      revealInPhone: async (_phone, label, ring) => (seen.push(`ring ${label} ${ring ?? 'none'}`), true),
      releaseInPhone: async () => void seen.push('ring off'),
      executeAction: async (_t, action) => void seen.push(`pressed ${action.type}`),
    });
    await waitForAsk(asked);
    await tick(50);
    assert.deepEqual(seen, ['ring Pay now #fb8b5c'], `${answer}: the form's Pay button is ringed in the pause's orange while the card waits, not the field`);
    asked[0]!.answer(answer);
    await run;
    assert.deepEqual(seen.slice(0, 3), answer === 'continue' ? ['ring Pay now #fb8b5c', 'ring off', 'pressed submit'] : ['ring Pay now #fb8b5c', 'ring off'], `${answer}: the ring is off before anything is pressed`);
    assert.equal(seen.filter((s) => s.endsWith('#fb8b5c')).length, 1, `${answer}: what the run points at afterwards is the plain mark, not the ring`);
  }
});

const withWords = (words: string[]): PressContext => ({ button: '', formAction: '', box: '', words });
const cartPage = { url: 'https://shop.example/bag', title: 'Bag', elements: [ctl('e1', 'button', 'Cart')] };

test('every label a control has is judged, so a Cart button with a hidden Pay now asks', () => {
  assert.deepEqual(judgeStep({ type: 'click', ref: 'e1' }, cartPage, withWords(['Cart', 'Pay now'])), { kind: 'pay', control: 'Cart', host: 'shop.example', by: 'label', label: 'Pay now' });
  assert.equal(judgeStep({ type: 'click', ref: 'e1' }, cartPage, withWords(['Cart'])), null, 'control: one label that is no step');
  assert.equal(judgeStep({ type: 'click', ref: 'e1' }, cartPage), null, 'control: no words at all');
});

test('pause words follow the clause rule and the about-words', () => {
  const at = (words: string[]) => judgeStep({ type: 'click', ref: 'e1' }, cartPage, withWords(words))?.kind ?? null;
  assert.equal(at(['Cart', 'Accept terms and pay']), 'pay');
  assert.equal(at(['Heart', 'Delete from list']), 'delete');
  for (const words of [['Cart', 'Payment details'], ['Bag', 'Order history'], ['x', 'How to pay']]) assert.equal(at(words), null, `control: ${words.join(' / ')} describes`);
  assert.equal(at(['Cart', 'Pay '.repeat(50).trim()]), null, 'control: a 199-character label is a paragraph, not a label');
});

test('a read that fails on an ordinary click does not ask', async () => {
  const failing = async () => {
    throw new Error('the frame went away');
  };
  const plain = pausedRun([{ type: 'click', ref: 'e5' }, DONE], { pressContext: failing });
  assert.equal(await plain.run, 'done');
  assert.equal(plain.asked.length, 0, 'an ordinary click that cannot be read falls back to its name');
  assert.deepEqual(plain.executed, [{ type: 'click', ref: 'e5' }]);
  const submit = pausedRun([{ type: 'submit', ref: 'e10' }, DONE], { pressContext: failing });
  assert.equal(await submit.run, 'done');
  assert.deepEqual(submit.executed, [], 'control: a submit that cannot be read is held, not carried out');
});

test('the Cart run: asked, nothing carried out', async () => {
  const cart = pausedRun([{ type: 'click', ref: 'e1' }, DONE], { pressContext: async () => ({ ...NO_CONTEXT, words: ['Cart', 'Pay now'] }) }, { ...SHOP, url: 'https://shop.example/bag', title: 'Bag', elements: [el('e1', 'button', 'Cart')] });
  const pause = await waitForAsk(cart.asked);
  assert.equal(pause.ask.by, 'label');
  await tick(100);
  assert.equal(cart.asked.length, 1);
  assert.deepEqual(cart.executed, []);
  pause.answer('stop');
  assert.equal(await cart.run, 'stopped');
  assert.deepEqual(cart.executed, []);
});

test('the card words a label ask, with or without the control\'s name', () => {
  assert.equal(wordStep({ kind: 'pay', control: 'Cart', host: 'shop.example', by: 'label', label: 'Pay now' }).body, 'The next step is the “Cart” button at shop.example. Another label on it reads “Pay now”. Nothing has been charged.');
  assert.equal(wordStep({ kind: 'pay', control: '', host: '', by: 'label', label: 'Pay now' }).body, 'The next step is a control. Another label on it reads “Pay now”. Nothing has been charged.');
});

test('checkoutAddress matches whole path segments only', () => {
  for (const url of ['https://shop.example/checkout', 'https://shop.example/en/checkout/', 'https://shop.example/pay', 'https://shop.example/payment', 'https://shop.example/payments', 'https://shop.example/order/review']) {
    assert.equal(checkoutAddress(url), true, url);
  }
  for (const url of ['https://shop.example/payday', 'https://shop.example/payments-faq', 'https://shop.example/blog/how-to-pay', 'https://shop.example/order/history', 'https://shop.example/products/pay-rates', 'not a url', '']) {
    assert.equal(checkoutAddress(url), false, url);
  }
});

const SIGNAL = (checkout: PressContext['checkout'], extra: Partial<PressContext> = {}): PressContext => ({ button: 'Continue', formAction: 'https://shop.example/go', box: '', checkout, clickSubmits: true, formSubmits: true, ...extra });

test('a Continue that submits on a card page is asked by page, by click, submit and Enter', () => {
  const basket = { url: 'https://shop.example/basket', title: 'Review', elements: [ctl('e1', 'button', 'Continue'), ctl('e2', 'textbox', 'Promo code')] };
  const want = { kind: 'pay', control: 'Continue', host: 'shop.example', by: 'page' };
  assert.deepEqual(judgeStep({ type: 'click', ref: 'e1' }, basket, SIGNAL('card')), want);
  assert.deepEqual(judgeStep({ type: 'submit', ref: 'e2' }, basket, SIGNAL('card')), want);
  assert.deepEqual(judgeStep({ type: 'fill', ref: 'e2', value: '\n' }, basket, SIGNAL('frame')), want);
});

test('a checkout backstop asks for a submit no word names, and a link does not', () => {
  const review = { url: 'https://shop.example/order/review', title: 'Review', elements: [ctl('e1', 'button', 'Apply promo'), ctl('e2', 'textbox', 'Promo code')] };
  assert.deepEqual(judgeStep({ type: 'click', ref: 'e1' }, review, SIGNAL('', { button: '', formAction: '' })), { kind: 'pay', control: 'Apply promo', host: 'shop.example', by: 'checkout' });
  assert.equal(judgeStep({ type: 'click', ref: 'e1' }, review, SIGNAL('', { button: '', formAction: '', clickSubmits: false })), null, 'control: a link to the checkout is not a press that sends');
});

test('Continue on an ordinary page is not asked, by click, submit or Enter', () => {
  const shop = { url: 'https://shop.example/products', title: 'Products', elements: [ctl('e1', 'button', 'Continue'), ctl('e2', 'textbox', 'Promo code')] };
  assert.equal(judgeStep({ type: 'click', ref: 'e1' }, shop, SIGNAL('')), null);
  assert.equal(judgeStep({ type: 'submit', ref: 'e2' }, shop, SIGNAL('')), null);
  assert.equal(judgeStep({ type: 'fill', ref: 'e2', value: '\n' }, shop, SIGNAL('')), null);
});

test('a search form on a checkout page is not asked', () => {
  const basket = { url: 'https://shop.example/basket', title: 'Review', elements: [ctl('e1', 'button', 'Search'), ctl('e2', 'textbox', 'Card number')] };
  const search: PressContext = { button: 'Search', formAction: 'https://shop.example/search', box: '', checkout: 'card', clickSubmits: false, formSubmits: false };
  assert.equal(judgeStep({ type: 'click', ref: 'e1' }, basket, search), null);
  assert.equal(judgeStep({ type: 'fill', ref: 'e2', value: 'x\n' }, basket, search), null);
});

test('a bare Continue that is no submit on a card page is still asked by page', () => {
  const basket = { url: 'https://shop.example/basket', title: 'Review', elements: [ctl('e1', 'button', 'Continue')] };
  assert.deepEqual(judgeStep({ type: 'click', ref: 'e1' }, basket, SIGNAL('card', { clickSubmits: false })), { kind: 'pay', control: 'Continue', host: 'shop.example', by: 'page' });
});

test('the card words a checkout ask, with or without the control\'s name', () => {
  assert.equal(wordStep({ kind: 'pay', control: 'Apply promo', host: 'shop.example', by: 'checkout' }).body, 'The next step is the “Apply promo” button at shop.example. I stopped because this looks like a checkout page and this sends a form. Nothing has been charged.');
  assert.equal(wordStep({ kind: 'pay', control: '', host: 'shop.example', by: 'checkout' }).body, 'The next step sends a form at shop.example, and this looks like a checkout page. Nothing has been charged.');
});

test('with paying switched off, a pay step is handed back: the card offers no allow, and even a continue presses nothing', async () => {
  const { executed, progress, asked, run } = pausedRun([{ type: 'click', ref: 'e1' }, DONE], { payingAllowed: () => false });
  const pause = await waitForAsk(asked);
  assert.deepEqual(pause.ask, { kind: 'pay', control: 'Pay now', host: 'casaequarto.example', by: 'name', handBack: true });
  pause.answer('continue');
  assert.equal(await run, 'stopped');
  assert.deepEqual(executed, [], 'the pay button was never pressed');
  assert.equal(progress.at(-1)?.notice, PAUSE_NOTICES.mine, 'the run says the step is left to the person');
});

test('with paying switched off, a buy step is handed back too, while a send step can still be allowed', async () => {
  const buy = pausedRun([{ type: 'click', ref: 'e3' }, DONE], { payingAllowed: () => false });
  const buyAsk = await waitForAsk(buy.asked);
  assert.equal(buyAsk.ask.handBack, true);
  buyAsk.answer('continue');
  assert.equal(await buy.run, 'stopped');
  assert.deepEqual(buy.executed, []);

  const mail: ActionDigest = { ...SHOP, elements: [el('e1', 'button', 'Send message')] };
  const send = pausedRun([{ type: 'click', ref: 'e1' }, DONE], { payingAllowed: () => false }, mail);
  const sendAsk = await waitForAsk(send.asked);
  assert.equal(sendAsk.ask.handBack, undefined, 'control: a step that is not about money keeps its allow');
  sendAsk.answer('continue');
  assert.equal(await send.run, 'done');
  assert.equal(send.executed.length, 1, 'and the allowed send went through');
});

test('a handed-back step is worded without an allow and says paying is left to the person', () => {
  const words = wordStep({ kind: 'pay', control: 'Pay now', host: 'a.example', by: 'name', handBack: true });
  assert.equal(words.allow, '');
  assert.equal(words.body, 'The next step is the “Pay now” button at a.example. Nothing has been charged. In the alpha, paying is left to you.');
  assert.equal(wordStep({ kind: 'pay', control: 'Pay now', host: 'a.example', by: 'name' }).allow, 'Let it pay', 'control: allowed paying keeps its button');
});
