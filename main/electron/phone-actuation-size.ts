/**
 * The size the Assistant's actuation window opens at, kept free of Electron so tests can reach it. Falls back to
 * client/src/phoneSize.ts's DEFAULT_PHONE_SIZE (390x700) while nobody has chosen a size in Settings.
 */

export interface PersistedPhoneSize {
  modelId: string;
  width: number;
  height: number;
}

/** Mirrors client/src/phoneSize.ts's DEFAULT_PHONE_SIZE (width/height only -- actuate.ts has no use for modelId). */
export const DEFAULT_ACTUATION_WIDTH = 390;
export const DEFAULT_ACTUATION_HEIGHT = 700;

/** Every window the Assistant drives is this wide: a desktop layout shows content a phone's hides behind menus. */
export const ACTUATION_WIDTH = 1280;

/** The 1280-wide window in the phone's aspect, so a picture of it fits the panel it is shown in. */
export function desktopSizeLike(phone: { width: number; height: number }): { width: number; height: number } {
  return { width: ACTUATION_WIDTH, height: Math.round((ACTUATION_WIDTH * phone.height) / phone.width) };
}

/**
 * Given whatever's persisted (or null/undefined, or a malformed value that
 * slipped past JSON.parse), returns the width/height the actuation window
 * should open at. Deliberately defensive about the shape -- this reads a
 * user-writable file on disk, not a value this process itself just produced.
 */
export function resolveActuationSize(
  persisted: PersistedPhoneSize | null | undefined,
): { width: number; height: number } {
  if (
    persisted &&
    Number.isFinite(persisted.width) &&
    Number.isFinite(persisted.height) &&
    persisted.width > 0 &&
    persisted.height > 0
  ) {
    return { width: persisted.width, height: persisted.height };
  }
  return { width: DEFAULT_ACTUATION_WIDTH, height: DEFAULT_ACTUATION_HEIGHT };
}
