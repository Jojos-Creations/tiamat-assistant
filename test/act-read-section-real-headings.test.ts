/**
 * The `read` action's section: it ends at the next real heading, not at one an ad, a related-recipes block or a hidden
 * template drew mid-list, and it says which heading it stopped at. Runs the production script and reply in jsdom.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { formatSection, readSectionScript } from '../main/electron/read-section.js';
import { READ_SECTION_CHARS } from '../act/digest.js';
import { standInLayout } from './support/jsdom-layout.js';

/** The production script run in a jsdom document built from `html`, then the production reply built from its JSON. */
function readSection(html: string, heading: string): Promise<string> {
  const { window } = new JSDOM(`<!doctype html><body>${html}</body>`, { runScripts: 'outside-only', pretendToBeVisual: true });
  standInLayout(window);
  return Promise.resolve(formatSection(window.eval(readSectionScript(heading, READ_SECTION_CHARS)) as string));
}

const STEPS = '<p>Step one: mix the flour.</p><p>Step two: bake it.</p>';
const TAIL = '<p>Step three: serve warm.</p>';

test('a real heading after the section still ends it, and the reply says which', async () => {
  const out = await readSection(`<h2>Directions</h2>${STEPS}<h2>Tips</h2><p>Use fresh flour.</p>`, 'Directions');
  assert.match(out, /Step two: bake it\./);
  assert.doesNotMatch(out, /fresh flour/);
  assert.match(out, /\[section ends before the next heading "Tips"\]/);
});

test('an ad heading, an aside, a hidden heading and a role=heading without a level do not end the section', async () => {
  const html = `<h2>Directions</h2>${STEPS}
    <div class="mntl-sc-block-adslot"><h2>Advertisement</h2></div>
    <aside><h2>You might also like</h2></aside>
    <h2 hidden>Hidden title</h2>
    <div style="display:none"><h2>Template heading</h2></div>
    <div role="heading">Pro tip label</div>
    <nav><h3>Jump to</h3></nav>
    ${TAIL}<h2>Tips</h2><p>Use fresh flour.</p>`;
  const out = await readSection(html, 'Directions');
  assert.match(out, /Step three: serve warm\./, out);
  assert.match(out, /\[section ends before the next heading "Tips"\]/);
  assert.doesNotMatch(out, /fresh flour/);
});

test('a role=heading with an aria-level is a real heading and ends the section', async () => {
  const out = await readSection(`<h2>Directions</h2>${STEPS}<div role="heading" aria-level="2">Notes</div><p>After.</p>`, 'Directions');
  assert.match(out, /\[section ends before the next heading "Notes"\]/);
  assert.doesNotMatch(out, /After\./);
});

test('a section that runs to the end of the page has no ends-before marker', async () => {
  const out = await readSection(`<h2>Directions</h2>${STEPS}`, 'Directions');
  assert.doesNotMatch(out, /section ends before/);
});

test('a recipe heading offers the page\'s JSON-LD steps when the visible list is shorter', async () => {
  const ld = JSON.stringify({ '@context': 'https://schema.org', '@graph': [{ '@type': 'Recipe', recipeInstructions: [{ '@type': 'HowToStep', text: 'Mix the flour and the water into a dough.' }, { '@type': 'HowToStep', text: 'Bake for forty minutes until golden.' }] }] });
  const html = `<script type="application/ld+json">${ld}</script><h2>Directions</h2><p>Mix.</p><h2>Tips</h2><p>x</p>`;
  const out = await readSection(html, 'Directions');
  assert.match(out, /structured recipe data lists these steps: 1\. Mix the flour and the water into a dough\. 2\. Bake for forty minutes/);
  const plain = await readSection(`<h2>Directions</h2><p>Mix.</p><h2>Tips</h2><p>x</p>`, 'Directions');
  assert.doesNotMatch(plain, /structured recipe data/, 'no JSON-LD, no offer');
  const other = await readSection(`<script type="application/ld+json">${ld}</script><h2>Notes</h2><p>Mix.</p>`, 'Notes');
  assert.doesNotMatch(other, /structured recipe data/, 'only a directions-like heading');
});

test('a reply built from hostile JSON is bounded, and says when the walk was cut short', () => {
  const json = JSON.stringify({ heading: 'H'.repeat(5000), text: 'word '.repeat(5000), more: false, cut: true, endsBefore: 'E'.repeat(5000) });
  const reply = formatSection(json);
  assert.match(reply, /^Section "H{120}" of the page: /);
  assert.ok(reply.length <= READ_SECTION_CHARS + 120 + 400, String(reply.length));
  assert.ok(reply.includes('too long to check in full'), reply.slice(-200));
  assert.ok(!formatSection(JSON.stringify({ heading: 'A', text: 'b', more: false })).includes('too long to check'));
});
