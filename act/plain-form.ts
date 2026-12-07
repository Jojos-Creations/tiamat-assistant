/** Whether a "Submit order" is an ordinary practice form's; fails closed: the ask stays unless the press lands on a practice host, the form was read whole, and nothing points at money, an account or a message. */
import { checkoutAddress } from './pay-signals.js';
import { sendsMoney, stepKindOfAddress, takesPayment } from './pay-page.js';
import { plainDestination } from './plain-destination.js';
import { clean, stepKindOfName } from './step-name.js';
import type { PressContext } from './pay-step.js';

/** The one generic name that says "order" without saying buy or pay: a practice form's "Submit order". */
export const PLAIN_ORDER_NAME = /^submit\s+(the\s+|your\s+|my\s+)?order$/i;

/** Any currency sign, a code, a currency's name, a price with decimals, or a word for what a shop, a cart or a payment is about. */
const MONEY_WORDS = new RegExp(
  [
    '\\p{Sc}',
    '\\d[.,]\\d{2}\\b',
    '\\b(usd|eur|gbp|chf|inr|cad|aud|nzd|jpy|cny|rmb|krw|sek|nok|dkk|pln|brl|mxn|rub|try|zar|thb|vnd|idr|kr|rs|rp)\\b',
    '\\b(dollars?|bucks?|cents?|euros?|pounds?|sterling|yen|yuan|won|rupees?|rupiah|francs?|pesos?|krona|kronor|krone|kroner|rand|lira|baht|dirhams?|reais|real)\\b',
    '\\b(sub-?total\\w*|total\\w*|shipping|postage|delivery fee|tax\\w*|vat|cart|basket|bag|checkout|pay\\w*|credit\\w*|debit\\w*|card\\w*|bill\\w*|invoice\\w*|receipt\\w*)',
    '\\b(gesamt\\w*|summe|preis\\w*|betrag|kosten|zahl\\w*|prix|precio\\w*|prezzo|pric\\w*|coupon\\w*|promo\\w*|discount\\w*|voucher\\w*|gift|donat\\w*|tip|tips|gratuity|charg\\w*|fees?|costs?|cash|wallet\\w*|bank|transfer|venmo|paypal|refund\\w*|deposit\\w*|rent\\w*|fare|fares|tickets?|buy\\w*|purchas\\w*|book(s|ing|ings)?|reserv\\w*|sale|sell\\w*|auction|bid|bids|bet|bets|stake|loan\\w*|donor)\\b',
  ].join('|'),
  'iu',
);
/** Words of signing up or in, or of a plan that goes on. */
const ACCOUNT_WORDS =
  /\b(passwords?|passcode|pin|sign[\s-]?(up|in|on|me)|log[\s-]?(in|on|out)|regist\w*|create (an |your |a |my )?account|open (an |your |a |my )?account|account\w*|subscri\w*|newsletter|member\w*|join\w*|enrol\w*|enroll\w*|user ?names?|trial|per (month|year|week|annum)|monthly|yearly|annual\w*|weekly|recurring|renew\w*|plan|plans|apply|application|waitlist|wait-list|rsvp|opt[\s-]?in|consent|agree)\b/i;
/** Words of sending a message or posting something. */
const MESSAGE_WORDS = /\b(messages?|comments?|repl(y|ies)|post(s|ing)?|publish\w*|send\w*|tweet\w*|email us|e-mail us|contact\w*|feedback|reviews?|rating|ratings|questions?|ask|enquir\w*|inquir\w*|write|tell us|get in touch|suggest\w*|report\w*|support|chat|sms|submit(ted)? to)\b/i;

/**
 * Whether a press of "Submit order" is an ordinary form's submit: the whole form was read, and neither it, its address, the
 * page's address nor the page says anything of money, a checkout, an account or a message. Only then is "order" a word of
 * the form rather than of a shop. A page the read could not reach, a form cut short, or one that says any of those, keeps the ask.
 */
export function plainOrderForm(pressed: 'click' | 'submit', name: string | undefined, page: { url: string; title: string; excerpt?: string; elements: readonly { name: string; value?: string }[] }, context: PressContext | 'unread' | undefined): boolean {
  if (!context || context === 'unread' || !PLAIN_ORDER_NAME.test(clean(name))) return false;
  // A click must itself submit the form (a type=button control may run script), and the press must land on a practice host.
  if (context.formSubmits !== true || (pressed === 'click' && context.clickSubmits !== true) || !plainDestination(page, context) || context.checkout || context.box || checkoutAddress(page.url) || checkoutAddress(context.formAction) || sendsMoney(context.formAction) || checkoutAddress(context.buttonFormAction) || sendsMoney(context.buttonFormAction)) return false;
  if (stepKindOfAddress(context.formAction) || stepKindOfAddress(context.buttonFormAction) || takesPayment(page)) return false;
  // A form the read cut short may have lost its money notice, which sits by the button; an empty read saw nothing.
  if (context.formClipped !== false || !context.formText) return false;
  // Another control that names a step (Place order, Pay, Send) means the page is more than a practice form.
  if (page.elements.some((e) => !PLAIN_ORDER_NAME.test(clean(e.name)) && stepKindOfName(clean(e.name)))) return false;
  const words = [page.title, context.formText, page.excerpt ?? '', ...(context.words ?? []), ...page.elements.map((e) => `${e.name} ${e.value ?? ''}`)].join(' ');
  return !MONEY_WORDS.test(words) && !ACCOUNT_WORDS.test(words) && !MESSAGE_WORDS.test(words);
}
