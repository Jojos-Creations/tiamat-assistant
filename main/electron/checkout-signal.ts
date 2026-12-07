/**
 * Page-side reading of whether a document is a checkout, for the backstop before paying (addons/assistant/act/pay-step.ts). Runs in the
 * same page script as CONTROL_NAME_FNS and returns 'card', 'frame' or ''.
 */

/**
 * The hosts of card processors whose payment frames are cross-origin, so their fields cannot be read from the page. This
 * names the processors, not the sites that use them: a page is a checkout because it embeds one.
 */
export const PAYMENT_FRAME_HOSTS = /(^|\.)(stripe|braintreegateway|adyen|paypal)\.com$/i;

export const CHECKOUT_FN = `
  // WHATWG's autofill tokens: browsers and password managers already key card fields on these, so a page that sets them
  // says it takes a card.
  const sbCardTokens = new Set(['cc-number', 'cc-exp', 'cc-exp-month', 'cc-exp-year', 'cc-csc']);
  // Fallback for pages that name a card field but do not set the autofill token.
  const sbCardName = /^(card[-_ ]?(number|num|no)|cc[-_ ]?(num|number|exp|cvc|cvv|csc)|cvc|cvv|cardnumber)/i;
  const sbPaymentHost = new RegExp(${JSON.stringify(PAYMENT_FRAME_HOSTS.source)}, 'i');
  function sbCheckoutSignal(doc) {
    try {
      for (const f of doc.querySelectorAll('input, select, textarea')) {
        if ((f.getAttribute('autocomplete') || '').toLowerCase().split(/\\s+/).some((t) => sbCardTokens.has(t))) return 'card';
      }
      for (const f of doc.querySelectorAll('input')) {
        if (String(f.type).toLowerCase() !== 'hidden' && (sbCardName.test(f.getAttribute('name') || '') || sbCardName.test(f.id || ''))) return 'card';
      }
      // A card field inside a cross-origin payment frame cannot be read, so the frame itself is the signal.
      for (const f of doc.querySelectorAll('iframe[src]')) {
        let host = '';
        try { host = new URL(f.getAttribute('src'), doc.baseURI).hostname; } catch { host = ''; }
        if (host && sbPaymentHost.test(host)) return 'frame';
      }
    } catch {
      // A document that cannot be read says nothing, which leaves the address and the card rules to decide.
    }
    return '';
  }`;
