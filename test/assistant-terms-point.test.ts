/**
 * The point the Assistant adds to the launch terms. The gate ticks each point by its id and waits for every one, so the
 * point must have an id of its own and must not be drawn as the money point. Harness import stays FIRST.
 */
import './support/jsdom-globals.js';
import './hostFixture.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { type RendererHost } from 'tiamat-renderer-host';
import { registerAssistantSeams } from '../renderer/assistant/register.js';

type Seams = Parameters<RendererHost['registerSeams']>[0];

/** What the gate is given when the Assistant registers: the seams it passed to the host. */
function registered(): Seams {
  let given: Seams | undefined;
  registerAssistantSeams({ registerSeams: (seams: Seams) => void (given = seams) } as unknown as RendererHost);
  assert.ok(given, 'registering passes the seams to the host');
  return given;
}

/** The ids of the points the Browser's own terms ask, which the Assistant's must not share. */
const BROWSER_POINT_IDS = ['bugs', 'money', 'seller'];

test('the Assistant adds one point to the launch terms, with an id of its own, in plain words, and not the red money point', () => {
  const { termsPoints } = registered();
  assert.equal(termsPoints.length, 1, 'one point: with the Browser\'s three, the gate shows four');
  const [point] = termsPoints;
  assert.equal(point!.id, 'ai');
  assert.ok(!BROWSER_POINT_IDS.includes(point!.id), 'a shared id would tick two points at once');
  assert.equal(point!.money, undefined, 'the red is the Browser\'s money point alone');
  const words = `${point!.lead}${point!.rest}`;
  assert.match(point!.lead, /\bAI\b/, 'the bold lead says what the person is agreeing to');
  assert.match(words, /mistakes/);
  assert.match(words, /acts as me where I am signed in/);
});
