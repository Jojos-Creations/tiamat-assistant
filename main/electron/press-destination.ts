/**
 * Page-side reading of where a press sends (addons/assistant/act/plain-destination.ts): an element's own address attribute resolved
 * against the document's base, so a button's formaction is read as well as its form's action. Runs in the same page
 * script as the rest of the press read (addons/assistant/main/electron/actuate-press.ts).
 */
/** The unparseable marker: an attribute that is there but broken must not read as "no formaction", which would fall back to the form's. */
export const UNPARSEABLE_ADDRESS = 'unparseable:';
export const DESTINATION_FN = `
  // '' for no such attribute. An empty one is the document's own URL (not its <base>), as the browser reads it; spaces only is untrusted.
  const sbAddress = (el, attr) => {
    const v = el ? el.getAttribute(attr) : null;
    if (v === null) return '';
    if (v === '') return el.ownerDocument.URL;
    try { if (v.trim() !== '') return new URL(v, el.ownerDocument.baseURI).href; } catch {}
    return ${JSON.stringify(UNPARSEABLE_ADDRESS)};
  };
  // No action attribute is the document's own URL; a form that is absent has none.
  const sbFormAddress = (form) => (!form ? '' : form.getAttribute('action') === null ? form.ownerDocument.URL : sbAddress(form, 'action'));
`;
/** What the page script returned for a button's formaction, bounded; anything but a string is unread and so unparseable. */
export const boundedAddress = (v: unknown): string => (typeof v === 'string' ? v.slice(0, 500) : UNPARSEABLE_ADDRESS);
