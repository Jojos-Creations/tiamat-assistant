/** The words of a JavaScript box, on the digest and on the dialog action (kept apart from types.ts, whose size is held). */

import type {} from './types.js';

declare module './types.js' {
  interface ActionDigest {
    /** The words of a JavaScript box the browser itself saw the page open (never read from the page's text): what a yes to it is judged and armed by. */
    box?: string;
  }
  interface AgentAction {
    /** Set by the run alone, for a dialog action: the digest's `box`. Whatever a model proposes here is dropped. */
    box?: string;
  }
}
