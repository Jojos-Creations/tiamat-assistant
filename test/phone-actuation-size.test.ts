/**
 * addons/assistant/main/electron/phone-actuation-size.ts's pure resolveActuationSize -- see that
 * file's own header for why it has zero Electron dependencies.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ACTUATION_WIDTH,
  desktopSizeLike,
  resolveActuationSize,
  DEFAULT_ACTUATION_WIDTH,
  DEFAULT_ACTUATION_HEIGHT,
} from '../main/electron/phone-actuation-size.js';

test('a null persisted size (nobody has ever chosen a model) falls back to the 390x700 default', () => {
  assert.deepEqual(resolveActuationSize(null), { width: DEFAULT_ACTUATION_WIDTH, height: DEFAULT_ACTUATION_HEIGHT });
});

test('undefined persisted size also falls back to the default', () => {
  assert.deepEqual(resolveActuationSize(undefined), {
    width: DEFAULT_ACTUATION_WIDTH,
    height: DEFAULT_ACTUATION_HEIGHT,
  });
});

test('a valid persisted size (e.g. Pixel 6/7) is used verbatim', () => {
  assert.deepEqual(resolveActuationSize({ modelId: 'pixel67', width: 412, height: 915 }), {
    width: 412,
    height: 915,
  });
});

test('a persisted size explicitly set back to the built-in default still resolves to 390x700', () => {
  assert.deepEqual(resolveActuationSize({ modelId: 'default', width: 390, height: 700 }), {
    width: 390,
    height: 700,
  });
});

test('a malformed persisted size (zero/negative/NaN width or height) falls back to the default rather than opening a degenerate window', () => {
  assert.deepEqual(resolveActuationSize({ modelId: 'x', width: 0, height: 700 }), {
    width: DEFAULT_ACTUATION_WIDTH,
    height: DEFAULT_ACTUATION_HEIGHT,
  });
  assert.deepEqual(resolveActuationSize({ modelId: 'x', width: 412, height: -1 }), {
    width: DEFAULT_ACTUATION_WIDTH,
    height: DEFAULT_ACTUATION_HEIGHT,
  });
  assert.deepEqual(resolveActuationSize({ modelId: 'x', width: NaN, height: 915 }), {
    width: DEFAULT_ACTUATION_WIDTH,
    height: DEFAULT_ACTUATION_HEIGHT,
  });
});

test('the actuation window is 1280 wide in the phone\'s aspect, rounded', () => {
  assert.equal(ACTUATION_WIDTH, 1280);
  assert.deepEqual(desktopSizeLike({ width: 390, height: 700 }), { width: 1280, height: 2297 });
  assert.deepEqual(desktopSizeLike({ width: 412, height: 915 }), { width: 1280, height: 2843 });
  assert.deepEqual(desktopSizeLike({ width: 1280, height: 800 }), { width: 1280, height: 800 });
});

test('the default phone size gives the default window', () => {
  assert.deepEqual(desktopSizeLike(resolveActuationSize(null)), { width: 1280, height: Math.round((1280 * DEFAULT_ACTUATION_HEIGHT) / DEFAULT_ACTUATION_WIDTH) });
});
