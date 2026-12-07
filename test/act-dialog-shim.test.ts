/** The replacement alert, confirm and prompt: dismissed and noted when unarmed, answered from the armed answer when armed. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import type { WebContents } from 'electron';
import { setOpenDialog } from '../main/electron/dialog-state.js';
import { answerOrArm, armDialogAnswer, dialogNoteOf, shimDialogs, withDialogNote } from '../main/electron/dialog-shim.js';

const source = readFileSync(new URL('../main/electron/dialog-shim-source.ts', import.meta.url), 'utf8');
const shim = /const SHIM = `([\s\S]*?)`;/.exec(source)![1]!;

function page() {
  const { window } = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only' });
  window.eval(shim);
  return window as unknown as { eval: (s: string) => unknown; __sbDialogs: { armed: unknown; last: { type: string; message: string } | null } };
}

test('an unarmed prompt returns null and is remembered with its words', () => {
  const w = page();
  assert.equal(w.eval("prompt('Your name?', 'x')"), null);
  assert.equal(w.__sbDialogs.last?.type, 'prompt');
  assert.equal(w.__sbDialogs.last?.message, 'Your name?');
  assert.equal(w.eval("confirm('Sure?')"), false);
});

test('an armed prompt returns the text once, then dismisses again', () => {
  const w = page();
  w.__sbDialogs.armed = { accept: true, text: 'tiamat', message: 'Your name?' };
  assert.equal(w.eval("prompt('Your name?')"), 'tiamat');
  assert.equal(w.eval("prompt('Your name?')"), null);
});

test('an armed accept makes a confirm true and a bare prompt return its default', () => {
  const w = page();
  w.__sbDialogs.armed = { accept: true, message: 'Sure?' };
  assert.equal(w.eval("confirm('Sure?')"), true);
  w.__sbDialogs.armed = { accept: true, message: 'Name?' };
  assert.equal(w.eval("prompt('Name?', 'dflt')"), 'dflt');
  w.__sbDialogs.armed = { accept: true, message: null };
  assert.equal(w.eval("confirm('Sure?')"), false, 'an armed answer with no words matches no box');
  w.__sbDialogs.armed = { accept: true };
  assert.equal(w.eval("confirm('Sure?')"), false, 'nor one that has no message at all');
});

/** A WebContents stand-in whose main frame is the jsdom page: enough for the notes and arming the shim's wrappers send. */
function target() {
  const { window } = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only' });
  const wc = { isDestroyed: () => false, debugger: { isAttached: () => false }, mainFrame: { executeJavaScript: async (script: string) => window.eval(script) } };
  return { wc: wc as unknown as WebContents, page: window as unknown as { eval: (s: string) => unknown } };
}

test('the digest\'s note quotes the box the page had dismissed, and the dialog action arms a yes for that box only', async () => {
  const { wc, page } = target();
  await shimDialogs(wc);
  assert.equal(page.eval("confirm('Pay $500 now?')"), false);
  const note = await dialogNoteOf(wc);
  assert.match(note ?? '', /Pay \$500 now\?/);
  await assert.rejects(armDialogAnswer(wc, { accept: true }), /no JavaScript box was noted/, 'nothing is armed without the words that were judged');
  const said = await armDialogAnswer(wc, { accept: true }, 'Pay $500 now?');
  assert.match(said, /will be accepted/);
  assert.equal(page.eval("confirm('Delete everything?')"), false, 'a different box is dismissed, not answered');
  assert.equal(page.eval("confirm('Pay $500 now?')"), true, 'the box that was allowed is answered');
  assert.equal(page.eval("confirm('Pay $500 now?')"), false, 'once');
  const withNote = await withDialogNote(wc, { excerpt: 'page text' });
  assert.equal(withNote.box, 'Pay $500 now?', 'the words the browser saw are the digest\'s box');
  assert.match(withNote.excerpt, /^A JavaScript confirm box opened .*page text$/s);
});

test('a box that is open is answered only when its words are the ones that were judged', async () => {
  const sent: unknown[] = [];
  const wc = { isDestroyed: () => false, debugger: { isAttached: () => true, sendCommand: async (m: string, p: unknown) => void sent.push([m, p]) } } as unknown as WebContents;
  setOpenDialog(wc, { type: 'confirm', message: 'Delete everything?', defaultPrompt: '' });
  await assert.rejects(answerOrArm(wc, { accept: true }, 'Pay $500 now?'), /not the one that was allowed/);
  await assert.rejects(answerOrArm(wc, { accept: true }, undefined), /not the one that was allowed/);
  assert.deepEqual(sent, [], 'nothing was sent to the page');
  assert.match(await answerOrArm(wc, { accept: true }, 'Delete everything?'), /accepted the confirm box/);
  assert.equal(sent.length, 1, 'positive control: the box that was allowed is answered');
});
