import { definePrefOnce } from './definePrefOnce.js';
import { DEFAULT_RUN_MODE, isRunMode, type RunMode } from '../act/run-modes.js';

/** Fast or Accurate for the Assistant's adventures: how many steps and how long a run may take. Kept until changed. */
export const assistantRunMode = definePrefOnce<RunMode>({
  key: 'assistantRunMode',
  fallback: DEFAULT_RUN_MODE,
  parse: (v) => (isRunMode(v) ? v : null),
});
