/** The dialog action's value, and the words it is carried out for: no imports, so the validator and the pause share it. */

/** What a dialog action's value means: accept (with the text a prompt is answered with, if any) or dismiss. */
export function parseDialogAnswer(value: string): { accept: boolean; text?: string } {
  const v = value.trim();
  if (/^(dismiss|cancel|no)$/i.test(v)) return { accept: false };
  if (/^(accept|ok|yes)$/i.test(v) || v === '') return { accept: true };
  return { accept: true, text: value };
}

/** Whether a dialog action's value says yes: anything but dismiss lets the page go on with what the box asked. */
export const acceptsDialog = (value: string | undefined): boolean => parseDialogAnswer(value ?? '').accept;

/** `action` as it is carried out: a dialog action carries the words of the box the browser noted (the digest's, never the model's), any other none. */
export function withJudgedBox<A extends { type: string; box?: string }>(action: A, digest: { box?: string }): A {
  const { box: _ignored, ...rest } = action;
  return (action.type === 'dialog' && digest.box !== undefined ? { ...rest, box: digest.box } : rest) as A;
}
