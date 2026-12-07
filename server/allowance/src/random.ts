/** Uniform random integers from the platform's random source. */

const RANGE = 2 ** 32;

/** A random integer from 0 to `n - 1`, each equally likely; `n` is a whole number from 1 to 2^32. */
export function randomBelow(n: number): number {
  // Values at or past the last whole multiple of n would favour the low results, so they are drawn again.
  const limit = RANGE - (RANGE % n);
  const word = new Uint32Array(1);
  do crypto.getRandomValues(word);
  while (word[0]! >= limit);
  return word[0]! % n;
}
