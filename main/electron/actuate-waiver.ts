/** Whether the goal's own login waives a login wall, judged on the page as it is after any wait (a shell that built a sign-up form while waiting is not the form read before it). */

import type { WebContents } from 'electron';
import { testLoginWaivesWall } from '../../act/goal-login.js';
import type { WallDetection } from '../../act/walls.js';
import { liveDocForWallCheck } from './actuate-walls.js';

export async function loginWaived(target: WebContents, url: string, goal: string | undefined, detection: WallDetection, firstSignal: WallDetection['signal'], html: string, landedUrl: string): Promise<boolean> {
  let now = html;
  if (firstSignal === 'thin') {
    try {
      now = (await liveDocForWallCheck(target, url)).html;
    } catch {
      return false; // the page cannot be read again, so nothing is waived
    }
  }
  return testLoginWaivesWall(goal, detection, now, target.isDestroyed() ? landedUrl : target.getURL() || landedUrl);
}
