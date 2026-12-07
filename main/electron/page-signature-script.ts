/**
 * Where the page is and what it says, cheaply: the URL, the title and a hash of its text and of its controls' states.
 * Same-origin frames count too: a demo that lives in an iframe (a date picker, an embedded form) changes only there.
 */
export const PAGE_SIGNATURE_SCRIPT = `(() => {
  const docs = [document, ...Array.from(document.querySelectorAll('iframe')).map((f) => { try { return f.contentDocument; } catch (e) { return null; } }).filter(Boolean)];
  let h = 0;
  let s = 0;
  let len = 0;
  for (const d of docs) {
    const t = d.body ? d.body.innerText : '';
    len += t.length;
    for (let i = 0; i < t.length; i += 1) h = (h * 31 + t.charCodeAt(i)) | 0;
    for (const el of d.querySelectorAll('[aria-expanded],[aria-checked],[aria-selected],[aria-pressed],input,details')) {
      s = (s * 31 + (el.getAttribute('aria-expanded') || '').length + (el.checked ? 7 : 0) + (el.open ? 11 : 0) + (el.getAttribute('aria-selected') === 'true' ? 13 : 0) + (el.value ? el.value.length : 0)) | 0;
    }
  }
  return location.href + '|' + document.title + '|' + len + '|' + h + '|' + s;
})();`;
