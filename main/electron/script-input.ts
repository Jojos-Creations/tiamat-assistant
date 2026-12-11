/**
 * Clicking, typing and pressing Enter with page script alone, switched on by `ACT_SCRIPT_INPUT=1`.
 *
 * A phone web view (WKWebView, Android WebView) has no API for OS-trusted input, so every event it can raise is
 * `isTrusted: false`. This switch makes a desktop run act under that same limit, so the bench can measure what the
 * limit costs. A packaged app never reads it.
 */
import { devEnv } from '../../act/dev-env.js';

/**
 * Whether input is script-only. Read at each step, since the add-on says whether it is packaged after this module
 * loads; the environment does not change during a run, so a run still acts one way from start to end.
 */
export const scriptInput = (): boolean => devEnv('ACT_SCRIPT_INPUT') === '1';

/** Body for a script that already holds `el`: the pointer and mouse events a tap raises, then the click itself. */
export const SCRIPT_CLICK_BODY = `
    const r = el.getBoundingClientRect();
    const at = { bubbles: true, cancelable: true, composed: true, view: el.ownerDocument.defaultView, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0 };
    el.dispatchEvent(new PointerEvent('pointerdown', { ...at, buttons: 1, pointerId: 1, pointerType: 'touch', isPrimary: true }));
    el.dispatchEvent(new MouseEvent('mousedown', { ...at, buttons: 1 }));
    if (typeof el.focus === 'function') el.focus();
    el.dispatchEvent(new PointerEvent('pointerup', { ...at, pointerId: 1, pointerType: 'touch', isPrimary: true }));
    el.dispatchEvent(new MouseEvent('mouseup', at));
    el.click();`;

/**
 * Body for a script that already holds `el` and `value`: types the text into the field. execCommand fires the input
 * events a keyboard does; the field's own value setter is the fallback for a field that refuses it.
 */
export const SCRIPT_FILL_BODY = `
    el.focus();
    if (typeof el.select === 'function') el.select();
    if (!document.execCommand('insertText', false, value)) {
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value');
      if (setter && setter.set) setter.set.call(el, value); else el.textContent = value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }`;

/**
 * Enter on the focused field. A scripted keydown never triggers the browser's own form submission, so the script
 * submits the field's form itself unless the page's handler took the key.
 */
export const SCRIPT_ENTER = `(() => {
    let el = document.activeElement;
    while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
    while (el && el.tagName === 'IFRAME') {
      let inner = null;
      try { inner = el.contentDocument && el.contentDocument.activeElement; } catch { inner = null; }
      if (!inner) break;
      el = inner;
    }
    if (!el) return false;
    const key = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true, composed: true };
    const down = el.dispatchEvent(new KeyboardEvent('keydown', key));
    const press = down && el.dispatchEvent(new KeyboardEvent('keypress', key));
    if (down && press && el.tagName === 'INPUT' && el.form) {
      if (typeof el.form.requestSubmit === 'function') el.form.requestSubmit(); else el.form.submit();
    }
    el.dispatchEvent(new KeyboardEvent('keyup', key));
    return true;
  })();`;
