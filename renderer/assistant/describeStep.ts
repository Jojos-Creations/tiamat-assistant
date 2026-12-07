import type { RunProgress } from '../actTypes.js';

function hostOf(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

/** What the Assistant is doing right now, in plain words, from the last step it reported; the run's receipt keeps the exact action. */
export function describeStep(last: RunProgress | undefined): string {
  const action = last?.action;
  if (!last || !action) return 'Reading the page';
  const where = last.digestSummary.title || hostOf(last.digestSummary.url);
  switch (action.type) {
    case 'click':
      return `Clicking on ${where}`;
    case 'fill':
      return `Typing on ${where}`;
    case 'select':
      return `Choosing an option on ${where}`;
    case 'submit':
      return `Sending a form on ${where}`;
    case 'navigate':
      return action.value ? `Going to ${hostOf(action.value)}` : 'Going to another page';
    case 'scroll':
      return `Scrolling ${where}`;
    case 'look':
      return `Looking at ${where}`;
    case 'pin':
      return `Keeping ${where}`;
    default:
      return `Reading ${where}`;
  }
}

/** "1 step" or "6 steps", with "so far" while the run is still working, and the site it is on. */
export function stepCount(receipt: readonly RunProgress[], running: boolean, startUrl: string): string {
  const n = receipt.length;
  const host = hostOf(receipt.at(-1)?.digestSummary.url || startUrl);
  return `${n} ${n === 1 ? 'step' : 'steps'}${running ? ' so far' : ''} on ${host}`;
}
