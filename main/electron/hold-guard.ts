/** Keeps a throw in the pause's own judging from ending the run in a crash: it asks, or stops with a notice, and nothing is pressed. */
import { dialogStep } from '../../act/dialog-step.js'; import { dropStep } from '../../act/drop-step.js'; import { judgeStep, PAUSE_NOTICES, type PressContext, type StepAction, type StepAsk } from '../../act/pay-step.js';
import type { ActionDigest, AgentAction } from '../../act/types.js';
import type { Held } from './act-step-pause.js';

/** judgeStep, except that a throw is taken for a step that could not be judged, which is asked about like an unread form. */
export function judgeSafely(action: StepAction, digest: ActionDigest, context?: PressContext | 'unread'): StepAsk | null {
  try {
    return action.type === 'dialog' ? dialogStep(action, digest) : (dropStep(action, digest) ?? judgeStep(action, digest, context));
  } catch {
    let host = '';
    try {
      host = new URL(digest.url).host;
    } catch {
      // No host to name; the card still asks.
    }
    return { kind: 'send', control: '', host, by: 'unread' };
  }
}

/** A pause that throws anywhere ends the run at that step without the press, with a notice, rather than reaching the loop as an exception. */
export function guardHold<R>(hold: (action: AgentAction, digest: ActionDigest, read?: R) => Promise<Held>): (action: AgentAction, digest: ActionDigest, read?: R) => Promise<Held> {
  return async (action, digest, read) => {
    try {
      return await hold(action, digest, read);
    } catch {
      return { kind: 'end', result: 'stuck', notice: PAUSE_NOTICES.unjudged };
    }
  };
}
