import type { WallEvent } from '../assistantTypes.js';

/** What the status bar says while a run waits on the person, or null when nothing is waiting. */
export function describeWall(wall: WallEvent | null): string | null {
  if (!wall || wall.type === 'wall-resumed') return null;
  if (wall.type === 'wall-timeout') return 'Gave up waiting for the page to clear';
  if (wall.kind === 'blocked') return `Stopped: ${wall.reason}`;
  return wall.kind === 'login' ? 'Sign in on the page to continue' : 'Complete the check on the page to continue';
}
