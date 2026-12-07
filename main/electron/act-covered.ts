/** How many times one run may be refused a click on the same covered element before it stops trying. */
export const MAX_COVERED_REFUSALS = 3;

export const COVERED_STOP =
  'Stopped: the button this needs stayed covered by something else on the page. It may not be shown at this window size; try a wider window, or close what is in front of it.';

/** Counts covered-click refusals per ref in one run, from the refusal messages `coveredMessage` writes. */
export class CoveredRefusals {
  private readonly counts = new Map<string, number>();

  /** Records `error` and says whether the run should stop: the same ref was refused as covered MAX_COVERED_REFUSALS times. */
  stopAfter(error: string): boolean {
    const ref = /^click: ref (\S+) is (?:still )?covered by /.exec(error)?.[1];
    if (!ref) return false;
    const n = (this.counts.get(ref) ?? 0) + 1;
    this.counts.set(ref, n);
    return n >= MAX_COVERED_REFUSALS;
  }
}
