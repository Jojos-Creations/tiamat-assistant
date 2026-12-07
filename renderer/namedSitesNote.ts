/** Which chip is the page and which the task names, in the app's words; a cross exists only on the named ones. */
export function noteOf(hasStart: boolean, named: number): string {
  const first = hasStart ? 'The first is this page. ' : '';
  const rest = named === 0 ? '' : named === 1 ? (hasStart ? 'The second is named in your task. ' : 'It is named in your task. ') : hasStart ? 'The rest are named in your task. ' : 'They are named in your task. ';
  return `${first}${rest}${named === 0 ? '' : 'Remove one to have me ask before I go there.'}`.trim();
}
