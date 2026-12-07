/** The rule for goals that ask to act at a moment or value: the Assistant cannot time actions, so it reports what it reached. Kept apart because prompt-rules.ts is at its size baseline. */

export const NO_TIMING_RULE = `- You cannot time actions; each turn takes seconds. If the goal asks to act at a moment or value, do your best, then say in done what was actually reached versus asked.`;
