/**
 * Page-side chooser of the button a submit presses, shared by the guard that judges the press (addons/assistant/main/electron/actuate-press.ts)
 * and the code that makes it (addons/assistant/main/electron/actuate-submit.ts), so the button judged is the button clicked.
 *
 * Injected into scripts that run in the page; defines `sbSubmitButton(el, form, enter)`: the ref'd control itself when it is a
 * submit button that can be pressed, otherwise the first submit button the form owns, in tree order, that a person could
 * press -- not disabled (nor in a disabled fieldset) and drawn on the page (a hidden "Save draft" ahead of a visible
 * "Delete account" is skipped, because it cannot be clicked). With `enter` true it is the browser's own default for an Enter press: the first non-disabled submit in tree order, hidden or not, never the ref'd control. Image inputs count, as they do for a browser; the form's
 * `elements` list omits them, so owners are read through the prototype (a field named "form" cannot stand in for it).
 */
export const DEFAULT_SUBMIT_FN = `
    function sbSubmitButton(el, form, enter) {
      const submits = (b) => {
        if (b.tagName !== 'BUTTON' && b.tagName !== 'INPUT') return false;
        const t = String(b.type).toLowerCase();
        if (t !== 'submit' && !(b.tagName === 'INPUT' && t === 'image')) return false;
        if (b.matches(':disabled')) return false;
        const r = b.getBoundingClientRect();
        return enter || (r.width > 0 && r.height > 0 && getComputedStyle(b).visibility !== 'hidden');
      };
      if (!enter && submits(el)) return el;
      if (!form) return null;
      const ownerOf = (b) => Object.getOwnPropertyDescriptor((b.tagName === 'BUTTON' ? HTMLButtonElement : HTMLInputElement).prototype, 'form').get.call(b);
      return Array.from(form.ownerDocument.querySelectorAll('button, input')).find((b) => submits(b) && ownerOf(b) === form) || null;
    }
`;
