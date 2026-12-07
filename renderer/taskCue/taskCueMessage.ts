/** What the toast says when an Assistant task in another space ends or stops to ask the person something. */
import type { ActRun } from '../actRuns.js';
import { answerOf } from '../assistant/AssistantRun.js';

export const TASK_CUE_STRINGS = {
  goToSpace: 'Go to space',
  done: (space: string) => `Task done in ${space}`,
  answered: (space: string, answer: string) => `Task done in ${space}: ${answer}`,
  stuck: (space: string) => `Task in ${space} couldn't finish`,
  signIn: (space: string) => `A task in ${space} needs you to sign in`,
  check: (space: string) => `A task in ${space} needs you to finish a check`,
  pillDone: 'task done',
  pillNeeds: 'a task needs you',
} as const;

/** Longest answer the toast quotes; the whole answer is in the space's Assistant panel. */
export const ANSWER_CHARS = 80;

/** The first non-blank line of `text`, cut to `max` characters with an ellipsis. */
export function oneLine(text: string, max = ANSWER_CHARS): string {
  const first = text.split('\n').find((line) => line.trim() !== '') ?? '';
  const flat = first.replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).trimEnd()}…`;
}

/** The toast for `run`, which ended or waits on the person, in the space named `space`; null when it earns none (the person stopped it). */
export function taskCueMessage(run: ActRun, space: string): string | null {
  if (run.phase === 'browsing') {
    if (run.wall?.type !== 'wall-detected') return null;
    if (run.wall.kind === 'login') return TASK_CUE_STRINGS.signIn(space);
    if (run.wall.kind === 'challenge') return TASK_CUE_STRINGS.check(space);
    return null;
  }
  if (run.phase === 'stopped') return null;
  if (run.phase === 'stuck') return TASK_CUE_STRINGS.stuck(space);
  const answer = answerOf(run);
  return answer ? TASK_CUE_STRINGS.answered(space, oneLine(answer)) : TASK_CUE_STRINGS.done(space);
}
