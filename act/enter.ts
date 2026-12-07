/**
 * The one rule for a fill that presses Enter: a value ending in a newline is typed and then Enter is pressed, which
 * submits a search box or a one-field form (addons/assistant/main/electron/actuate.ts), and which in a form also presses the form's default
 * submit button. The consent guard (addons/assistant/main/electron/act-service.ts) judges such a fill as the press it is, so both read the
 * rule from here and cannot drift apart.
 */

/** Whether a fill's value ends in the newline that presses Enter after typing. */
export function pressesEnter(value: string | undefined): boolean {
  return typeof value === 'string' && /[\r\n]$/.test(value);
}

/** What is typed before Enter: the value without its trailing newlines. */
export function withoutEnter(value: string): string {
  return value.replace(/[\r\n]+$/, '');
}
