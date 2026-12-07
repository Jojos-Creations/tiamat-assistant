/** The one list of action types the validator, the prompt's tool schema and the parser all read from. */

export const ACTION_TYPE_LIST = [
  'click',
  'fill',
  'select',
  'submit',
  'navigate',
  'scroll',
  'press',
  'drag',
  'dialog',
  'look',
  'read',
  'pin',
  'spread',
  'done',
  'stuck',
] as const;
