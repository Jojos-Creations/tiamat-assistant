/**
 * What a form press would post, read in the page and bounded here. The page's world is not trusted, so every field is
 * coerced to its type and clamped on the way out.
 */
import type { PressContext } from '../../act/pay-step.js';

/** Statements run inside the press-read script, after `form`, `search`, `el` and `submits` exist. They leave `post` behind. */
export const postReadScript = (kind: string): string => `
    const editable = 'textarea, [contenteditable=""], [contenteditable="true"]';
    const textLength = (n) => String(('value' in n ? n.value : n.textContent) || '').length;
    const fields = form ? [...form.querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=hidden]):not([type=submit]):not([type=button]):not([type=image]):not([type=password]), ' + editable)] : [];
    const post = {
      sends: !!form && (${JSON.stringify(kind)} !== 'click' || submits(el)),
      formMethod: form ? (form.method === 'get' ? 'get' : 'post') : '',
      formTextBox: !!form && !!form.querySelector(editable),
      formSearch: search || !!(form && form.querySelector('input[type=search], [role="searchbox"]')),
      formChars: Math.min(5000, fields.reduce((sum, n) => sum + textLength(n), 0)),
      pageTextBox: [...el.ownerDocument.querySelectorAll(editable)].some((n) => String(('value' in n ? n.value : n.textContent) || '').trim() !== ''),
    };`;

export function boundedPost(raw: Record<string, unknown>): Pick<PressContext, 'sends' | 'formMethod' | 'formTextBox' | 'formSearch' | 'formChars' | 'pageTextBox'> {
  const chars = raw.formChars;
  return {
    ...(raw.formMethod === 'get' || raw.formMethod === 'post' ? { formMethod: raw.formMethod } : {}),
    sends: raw.sends === true,
    formTextBox: raw.formTextBox === true,
    formSearch: raw.formSearch === true,
    formChars: typeof chars === 'number' && chars > 0 ? Math.min(5000, Math.floor(chars)) : 0,
    pageTextBox: raw.pageTextBox === true,
  };
}
