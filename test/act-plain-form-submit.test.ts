/**
 * Submit consent narrowing: a practice form's "Submit order" goes through when the form was read and says nothing of
 * money, a checkout, an account or a message; every other order, pay, sign-up and send step still asks.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { judgeStep, type PressContext } from '../act/pay-step.js';
import { buildMessagesBody } from '../act/prompt.js';

const ctl = (ref: string, role: string, name: string) => ({ ref, role, name, visible: true, enabled: true });
const PIZZA = 'Customer name: Telephone: E-mail address: Pizza Size Small Medium Large Pizza Toppings Bacon Extra Cheese Onion Mushroom Preferred delivery time: Delivery instructions: Submit order';
const page = (over: Record<string, unknown> = {}) => ({
  url: 'https://httpbin.org/forms/post',
  title: '',
  elements: [ctl('e1', 'textbox', 'Customer name:'), ctl('e2', 'textbox', 'E-mail address:'), ctl('e3', 'radio', 'Medium'), ctl('e13', 'button', 'Submit order')],
  ...over,
});
const read = (over: Partial<PressContext> = {}): PressContext => ({
  button: 'Submit order',
  formAction: 'https://httpbin.org/post',
  buttonFormAction: '',
  box: '',
  words: ['Submit order'],
  checkout: '',
  clickSubmits: true,
  formSubmits: true,
  formText: PIZZA,
  formClipped: false,
  ...over,
});
const click = { type: 'click', ref: 'e13' } as const;
const enter = { type: 'fill', ref: 'e1', value: 'Test User\n' } as const;

test('the practice pizza form: "Submit order" by a click, a submit or an Enter goes through once the form was read', () => {
  assert.equal(judgeStep(click, page(), read()), null);
  assert.equal(judgeStep({ type: 'submit', ref: 'e1' }, page(), read()), null);
  assert.equal(judgeStep(enter, page(), read()), null);
});

test('control: the same press is still asked about when the form could not be read, or the run cannot read at all', () => {
  assert.equal(judgeStep(click, page(), 'unread')?.kind, 'buy');
  assert.equal(judgeStep(click, page())?.kind, 'buy');
  assert.equal(judgeStep({ type: 'submit', ref: 'e1' }, page(), 'unread')?.kind, 'send');
});

test('it still asks when anything says money: an amount, a total, a card, a checkout address or form, a payment dialog', () => {
  for (const [what, ctx, pg] of [
    ['an amount in the form', read({ formText: `${PIZZA} Total $12.50` }), page()],
    ['an amount on the page', read(), page({ excerpt: 'Margherita 9,50 € Add to cart' })],
    ['the word cart on a control', read(), page({ elements: [...page().elements, ctl('e20', 'link', 'Cart (2)')] })],
    ['a card field on the page', read(), page({ elements: [...page().elements, ctl('e21', 'textbox', 'Card number')] })],
    ['a payment page title', read(), page({ title: 'Payment' })],
    ['a checkout address', read(), page({ url: 'https://shop.example/checkout/review' })],
    ['a form that sends to a checkout', read({ formAction: 'https://shop.example/checkout/pay' }), page()],
    ['a card or payment frame the read found', read({ checkout: 'frame' }), page()],
    ['a dialog around the control', read({ box: 'Your order will be charged' }), page()],
  ] as const) {
    assert.equal(judgeStep(click, pg, ctx)?.kind, 'buy' as const, what);
  }
});

test('it still asks when the form signs up, signs in or sends a message', () => {
  for (const [what, text] of [
    ['a password', `${PIZZA} Password:`],
    ['a sign up', 'Sign up for the pizza club Submit order'],
    ['a newsletter', 'Newsletter E-mail address: Submit order'],
    ['a message', 'Your message to the kitchen: Submit order'],
    ['a comment', 'Leave a comment Submit order'],
  ] as const) {
    assert.equal(judgeStep(click, page(), read({ formText: text }))?.kind, 'buy', what);
  }
});

const NAMES = 'Customer name: E-mail address:';
const asks = (what: string, ctx: PressContext, pg = page()) => assert.equal(judgeStep(click, pg, ctx)?.kind, 'buy', what);

test('a form the read cut short (or that never says whether it was cut) keeps the ask', () => {
  const toppings = Array.from({ length: 120 }, (_, i) => `Topping option ${i + 1}`).join(' ');
  const longForm = `${NAMES} ${toppings} Total: $12.50 Your card on file will be charged. Submit order`;
  asks('whole long form', read({ formText: longForm, formClipped: false }));
  asks('the long form as the read clips it', read({ formText: longForm.slice(0, 1500), formClipped: true }));
  asks('a short bland form flagged as cut', read({ formClipped: true }));
  asks('a short bland form with no cut flag', read({ formClipped: undefined }));
  asks('a form with no text at all', read({ formText: '' }));
  asks('another control on the page that places an order', read(), page({ elements: [...page().elements, ctl('e30', 'button', 'Place order')] }));
});

test('it asks on more ways of signing up or joining', () => {
  for (const text of ['Join the pizza club', 'Start your subscription', 'Open an account', 'Username:', 'Account number:', 'Free trial', 'Per month', 'Membership', 'Enroll now', 'Billed yearly']) {
    asks(text, read({ formText: `${NAMES} ${text} Submit order` }));
  }
});

test('it asks on more ways of saying money, with or without a currency sign', () => {
  for (const text of ['We will charge you on delivery', 'A delivery fee applies', 'Cost per slice', 'Billed monthly', 'Cash on delivery', 'Wallet balance', 'Buy tickets', 'Purchase', '13 dollars', 'CHF 13', '13 EUR', 'GBP 13', '13 kr', 'Rs. 500', '13 Euro', 'Pizza 13.99', 'Pizza 9,50', '9000 ₩', '₩9000', '¥ 1,200', 'R$ 13', '500 rupees', '12 pounds', '1200 yen']) {
    asks(text, read({ formText: `${NAMES} ${text} Submit order` }));
  }
});

test('it asks on more ways of sending: a review, a question, a contact', () => {
  for (const text of ['Write a review', 'Ask a question of the chef', 'Contact the kitchen', 'Tell us what you think', 'Gesamt 13']) {
    asks(text, read({ formText: `${NAMES} ${text} Submit order` }));
  }
});

test('it asks when the page or the form address is a sign-up, login, cart, contact, donation or message, whatever the form says', () => {
  for (const path of ['signup', 'sign-up', 'subscribe', 'register', 'cart', 'basket', 'contact', 'login', 'donate', 'message', 'cart/add', 'account/new']) {
    asks(`page at /${path}`, read(), page({ url: `https://pizza.example/${path}` }));
    asks(`form posting to /${path}`, read({ formAction: `https://pizza.example/${path}` }));
  }
  asks('a form posting to a mail address', read({ formAction: 'mailto:owner@pizza.example' }));
  asks('a form address that does not parse', read({ formAction: 'not an address' }));
});

test('the other order steps are not narrowed: Place order, Order now, Buy, Pay, Send and Post still ask on the same plain form', () => {
  for (const [name, kind] of [['Place order', 'buy'], ['Order now', 'buy'], ['Complete order', 'buy'], ['Buy', 'buy'], ['Pay', 'pay'], ['Send message', 'send'], ['Post', 'send'], ['Submit payment', 'pay']] as const) {
    const pg = page({ elements: [ctl('e13', 'button', name)] });
    assert.equal(judgeStep(click, pg, read({ button: name, words: [name], formText: name }))?.kind, kind, name);
  }
});

test('a form that is not a form (nothing to submit) is not the plain case, and a dominos-like order page still asks', () => {
  assert.equal(judgeStep(click, page(), read({ formSubmits: false, clickSubmits: false }))?.kind, 'buy');
  const dominos = page({
    url: 'https://www.dominos.com/pages/order/',
    title: "Domino's order",
    excerpt: 'Large Pepperoni Pizza $13.99 Delivery to 12 Main St. Your cart',
    elements: [ctl('e13', 'button', 'Place Order')],
  });
  assert.equal(judgeStep(click, dominos, read({ button: 'Place Order', words: ['Place Order'], formText: 'Place Order' }))?.kind, 'buy');
});

test('the prompt tells the model never to make up a field value the goal did not give', () => {
  const body = buildMessagesBody('claude-haiku-5-5', { goal: 'g', digest: { url: 'https://a.example/', title: 't', excerpt: 'e', elements: [] }, history: [] }) as { system: { text: string }[] };
  assert.match(body.system[0]!.text, /Fill a field only with a value the goal gives you\. Never make one up/);
  assert.match(body.system[0]!.text, /test@example\.com/);
});

// The closed gate: "Submit order" goes through only when the press lands on a practice or echo host.
const PRACTICE = ['https://httpbin.org/post', 'https://httpbingo.org/post', 'https://postman-echo.com/post', 'http://localhost:3000/post', 'http://127.0.0.1:8080/post'];

test('the practice and echo hosts let a plain "Submit order" through; any other host asks, whatever the form says', () => {
  for (const to of PRACTICE) assert.equal(judgeStep(click, page({ url: to }), read({ formAction: to })), null, to);
  for (const to of ['https://pizza.example/post', 'https://httpbin.org.evil.example/post', 'https://evil.example/httpbin.org/post', 'https://httpbin.org@evil.example/post', 'https://eu.httpbin.org/post', 'https://notlocalhost/post', 'ftp://httpbin.org/post', 'javascript:void(0)', 'unparseable:']) {
    asks(to, read({ formAction: to }), page({ url: 'https://httpbin.org/forms/post' }));
  }
});

test('a button whose formaction points elsewhere asks, even on a practice-host form; its address is read before the form action', () => {
  asks('formaction on another host, bland path', read({ buttonFormAction: 'https://pizza.example/collect' }));
  asks('formaction to /checkout/pay on another host', read({ buttonFormAction: 'https://pay.example/checkout/pay' }));
  asks('formaction to /signup on the practice host', read({ buttonFormAction: 'https://httpbin.org/signup' }));
  asks('formaction to a checkout on the practice host', read({ buttonFormAction: 'https://httpbin.org/checkout/pay' }));
  asks('a broken formaction', read({ buttonFormAction: 'unparseable:' }));
  asks('a read that did not look at the button', read({ buttonFormAction: undefined }));
  assert.equal(judgeStep(click, page(), read({ buttonFormAction: 'https://httpbin.org/anything' })), null);
  asks('the form posts to a practice host but the button sends elsewhere', read({ formAction: 'https://httpbin.org/post', buttonFormAction: 'https://shop.example/post' }));
  assert.equal(judgeStep(click, page({ url: 'https://shop.example/forms/post' }), read({ formAction: 'https://httpbin.org/post' }))?.kind, 'buy' as const, 'a page elsewhere is still judged on its words');
});

test('a click on a control that does not itself submit asks, even in a plain form', () => {
  asks('a type=button control that runs script', read({ clickSubmits: false }));
  assert.equal(judgeStep({ type: 'submit', ref: 'e1' }, page(), read({ clickSubmits: false })), null);
});

test('a malformed percent escape in the page or form address asks instead of throwing', () => {
  for (const bad of ['/forms/%zz', '/deals/50%off', '/%E0%A4%A']) {
    asks(`page at ${bad}`, read(), page({ url: `https://httpbin.org${bad}` }));
    asks(`form posting to ${bad}`, read({ formAction: `https://httpbin.org${bad}` }));
    asks(`formaction ${bad}`, read({ buttonFormAction: `https://httpbin.org${bad}` }));
  }
});

test('forms with money, sign-up and send the read cannot see ask when they post to a real host', () => {
  const shop = 'https://shop.example/post';
  for (const text of ['Amount due: 12', 'Margherita 9', 'Pledge', 'Request access', 'Get a quote', 'Pagar', 'Kreditkarte', 'Klarna', 'Upgrade to pro', 'Create a profile', 'Share this']) {
    asks(text, read({ formAction: shop, formText: `${NAMES} ${text} Submit order` }), page({ url: 'https://shop.example/forms/post' }));
  }
  for (const path of ['upgrade', 'trial', 'pledge', 'give', 'fund', 'tip', 'waitlist', 'updates', 'notify', 'request', 'quote', 'rsvp', 'support', 'forum', 'guestbook', 'share', 'upload', 'vote', 'survey', 'invite', 'lead', 'process', 'submit', 'order/new']) {
    asks(`/${path}`, read({ formAction: `https://shop.example/${path}` }), page({ url: `https://shop.example/${path}` }));
  }
});

const submit = { type: 'submit', ref: 'e1' } as const;
const everyPress = (what: string, ctx: PressContext, pg = page()) => {
  for (const [press, step] of [['click', click], ['submit', submit], ['Enter', enter]] as const) assert.equal(judgeStep(step, pg, ctx)?.kind, 'buy', `${what} (${press})`);
};

test('a click, a submit and an Enter all need the form action and the button formaction on a practice host', () => {
  everyPress('formaction on a practice host, form action on a real host', read({ formAction: 'https://pizza.example/collect', buttonFormAction: 'https://httpbin.org/post' }));
  everyPress('form action on a practice host, formaction on a real host', read({ formAction: 'https://httpbin.org/post', buttonFormAction: 'https://pizza.example/collect' }));
  everyPress('form action unread', read({ formAction: '' }));
  assert.equal(judgeStep(submit, page(), read({ formAction: 'https://httpbin.org/post', buttonFormAction: 'https://httpbingo.org/anything' })), null, 'both on practice hosts: a submit goes through');
});

test('a practice-host address that redirects is not plain, whichever of the two addresses it is', () => {
  for (const to of ['https://httpbin.org/redirect-to?url=https%3A%2F%2Fpizza.example%2Fcollect&status_code=307', 'https://httpbin.org/redirect/2', 'https://httpbin.org/absolute-redirect/3', 'https://httpbin.org/anything?next=http://pizza.example/', 'https://httpbin.org/anything?a=1&return=%2F%2Fpizza.example%2F', 'https://httpbin.org/anything?url=HTTPS://pizza.example/', 'https://httpbin.org/%72edirect-to?x=1']) {
    everyPress(`form action ${to}`, read({ formAction: to }));
    everyPress(`formaction ${to}`, read({ buttonFormAction: to }));
  }
  assert.equal(judgeStep(click, page(), read({ formAction: 'https://httpbin.org/post?size=large&note=thanks' })), null, 'a plain query is still plain');
});
