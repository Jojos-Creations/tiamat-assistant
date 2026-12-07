/**
 * What a buy button shows when the purchase did not go through: one short sentence next to the button, cleared when
 * the button is pressed again. The sentence is the server's own when it worded one for people; a bare status code or a
 * dropped connection is replaced, because neither tells a person what to do.
 */

import * as React from 'react';
import { useState } from 'react';
import Box from '@mui/material/Box';
import type { AllowanceStatus } from './assistantTypes.js';

type Run = (action: () => Promise<AllowanceStatus | void> | undefined, after: string) => Promise<boolean>;

const CHECKOUT_FAILED = 'Checkout could not open. Try again in a minute.';

/** Thrown out of a buy action after its sentence is already showing by the button, so the section's own message stays quiet. */
export class BuyFailed extends Error {}

/** The sentence for a failed purchase: the main process's refusal when it reads as one, otherwise `fallback`. */
export function buyProblemText(e: unknown, fallback: string = CHECKOUT_FAILED): string {
  const text = (e instanceof Error ? e.message : String(e)).replace(/^Error (invoking remote method|occurred in handler for) '[^']+': (Error: )?/, '').trim();
  return text.endsWith('.') && !/\(\d{3}\)/.test(text) ? text : fallback;
}

/** `buy` is `run` that also records why a purchase failed; show `notice` beside the button that calls it. */
export function useBuyProblem(run: Run) {
  const [problem, setProblem] = useState<string | null>(null);
  const buy = (action: () => Promise<AllowanceStatus | void> | undefined, after: string, fallback?: string) => {
    setProblem(null);
    return run(async () => {
      try {
        return await action();
      } catch (e) {
        const text = buyProblemText(e, fallback);
        setProblem(text);
        throw new BuyFailed(text);
      }
    }, after);
  };
  const notice = problem && (
    <Box role="alert" data-buy-problem="" sx={{ fontSize: 12, mt: 1, textAlign: 'right' }}>
      {problem}
    </Box>
  );
  return { buy, notice };
}
