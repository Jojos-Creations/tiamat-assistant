import type { ActionDigest } from './types.js';

/** What a withheld password, card or one-time-code value reads as in the digest and the run history. */
export const SECRET_VALUE = '[hidden]';

/** The digest with every secret field's value withheld: the model learns the field is filled, never what with. */
export function withholdSecrets(digest: ActionDigest): ActionDigest {
  return {
    ...digest,
    elements: digest.elements.map((el) => (el.secret && el.value !== undefined ? { ...el, value: SECRET_VALUE } : el)),
  };
}
