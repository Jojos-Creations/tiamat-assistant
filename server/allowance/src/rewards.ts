/**
 * The reward ad: a person who has seen enough ads rolls a die once every REWARD_ROLL_DAYS for that many free
 * adventures. The server rolls, so the app cannot pick its own number. Every roll wins at least one and no roll is ever
 * sold, which keeps it clear of prize-draw rules (a prize, chance and a payment to enter).
 */

/** The die's faces: a roll adds 1 to this many free adventures. */
export const REWARD_FACES = 6;

const DAY_MS = 86_400_000;

/** REWARD_ROLL_DAYS in ms; unset or 0 turns the reward ad off. */
export function rewardRollMs(days: string | undefined): number {
  const n = Number(days);
  return Number.isInteger(n) && n > 0 ? n * DAY_MS : 0;
}

/** A fair roll of 1 to REWARD_FACES, from the platform's random source. */
export function rollFace(): number {
  // 252 is the largest multiple of 6 under 256, so the bytes above it are thrown away rather than skewing the roll.
  const byte = new Uint8Array(1);
  do crypto.getRandomValues(byte);
  while (byte[0]! >= 252);
  return (byte[0]! % REWARD_FACES) + 1;
}

/** When this account may roll next: now for one that never rolled. */
export const nextRollAt = (lastRoll: number | undefined, everyMs: number, now: number): number => (lastRoll === undefined ? now : Math.max(now, lastRoll + everyMs));
