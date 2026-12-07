/** The posting ask: what a press carries decides it, whatever the button is called, and a search never asks. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { judgePost, POST_TYPED_LIMIT, SEARCH_CHARS_LIMIT } from '../act/post-step.js';
import type { PressContext } from '../act/pay-step.js';
import { wordPostAsk } from '../act/site-step.js';
import type { DigestElement } from '../act/types.js';

const page = (elements: DigestElement[]) => ({ url: 'https://forum.example/t/1', elements });
const button = (name: string): DigestElement => ({ ref: 'b', role: 'button', name, visible: true, enabled: true });
const field = (role = 'textbox'): DigestElement => ({ ref: 'f', role, name: 'Reply', visible: true, enabled: true });
const ctx = (over: Partial<PressContext> = {}): PressContext => ({ button: 'Submit', formAction: 'https://forum.example/post', box: '', formMethod: 'post', clickSubmits: true, formSubmits: true, sends: true, formTextBox: false, formSearch: false, formChars: 0, pageTextBox: false, ...over });
const click = { type: 'click' as const, ref: 'b' };

test('a post form with a text area asks, whatever its button is called', () => {
  for (const name of ['Submit', 'Comment', 'Reply', 'Save', 'Share']) {
    const ask = judgePost(click, page([button(name)]), ctx({ formTextBox: true }), 0);
    assert.deepEqual(ask && [ask.ask, ask.host], ['post', 'forum.example'], name);
  }
});

test('a form holding more than the limit asks, and so does a run that has typed more than the limit', () => {
  assert.equal(judgePost(click, page([button('Send')]), ctx({ formChars: POST_TYPED_LIMIT + 1 }), 0) !== null, true);
  assert.equal(judgePost(click, page([button('Send')]), ctx({ formChars: POST_TYPED_LIMIT }), POST_TYPED_LIMIT) === null, true, 'control: at the limit it does not');
  assert.equal(judgePost(click, page([button('Send')]), ctx(), POST_TYPED_LIMIT + 1) !== null, true);
});

test('a search never asks: a search form, or a GET form with no text area and a short value', () => {
  assert.equal(judgePost(click, page([button('Go')]), ctx({ formSearch: true, formChars: POST_TYPED_LIMIT }), 0), null, 'a marked search form holding a short query');
  assert.equal(judgePost(click, page([button('Go')]), ctx({ formMethod: 'get', formChars: 40 }), 40), null, 'a GET box with 40 characters');
  assert.equal(judgePost(click, page([button('Go')]), ctx({ formMethod: 'get', formChars: SEARCH_CHARS_LIMIT + 1 }), 0) !== null, true, 'control: a long GET value is not a search');
  assert.equal(judgePost(click, page([button('Go')]), ctx({ formMethod: 'get', formTextBox: true, formChars: 5 }), 0) !== null, true, 'control: a GET form with a text area posts too');
});

test('a page controls the search mark, so a marked form holding a text area or more than the limit still asks', () => {
  assert.equal(judgePost(click, page([button('Go')]), ctx({ formSearch: true, formTextBox: true, formChars: 5 }), 5)?.ask, 'post', 'a text area under a search mark');
  assert.equal(judgePost(click, page([button('Go')]), ctx({ formSearch: true, formChars: POST_TYPED_LIMIT + 1 }), 0)?.ask, 'post', 'a long value under a search mark');
  assert.equal(judgePost(click, page([button('Go')]), ctx({ formSearch: true, formChars: 500 }), 500)?.ask, 'post', 'a long search-marked POST');
  assert.equal(judgePost(click, page([button('Go')]), ctx({ formSearch: true, formMethod: 'get', formChars: 80 }), 80), null, 'control: a marked GET search with a normal query goes');
});

test('Enter and submit are judged by the same form as a click', () => {
  const enter = { type: 'fill' as const, ref: 'f', value: 'hello\n' };
  assert.equal(judgePost(enter, page([field()]), ctx({ formTextBox: true }), 5) !== null, true);
  assert.equal(judgePost({ type: 'submit', ref: 'f' }, page([field()]), ctx({ formTextBox: true }), 0) !== null, true);
  assert.equal(judgePost({ type: 'fill', ref: 'f', value: 'hello' }, page([field()]), ctx({ formTextBox: true }), 5), null, 'control: typing without Enter presses nothing');
});

test('a button outside any form asks when the run typed into a text area or editable box on the page', () => {
  const none = ctx({ formAction: '', clickSubmits: false, formSubmits: false, sends: false, formMethod: undefined });
  assert.equal(judgePost(click, page([button('Comment')]), { ...none, pageTextBox: true }, 12) !== null, true);
  assert.equal(judgePost(click, page([button('Comment')]), { ...none, pageTextBox: false }, 12), null, 'control: nothing typed into a box');
  assert.equal(judgePost(click, page([button('Comment')]), { ...none, pageTextBox: true }, 0), null, 'control: the run typed nothing');
});

test('with no read of the press nothing is asked, and an unread press is left to the pay pause', () => {
  assert.equal(judgePost(click, page([button('Submit')]), undefined, 99), null);
  assert.equal(judgePost(click, page([button('Submit')]), 'unread', 99), null);
});

test('the posting card says where it goes, with the app\'s words only', () => {
  const words = wordPostAsk({ ask: 'post', host: 'forum.example', offers: ['continue', 'mine', 'stop'] });
  assert.equal(words.title, 'I stopped before posting');
  assert.equal(words.body, 'The next step sends what I typed to forum.example, where others may see it.');
  assert.deepEqual(words.answers.map((a) => a.label), ['Let it post', "I'll finish it myself", 'Stop the adventure']);
});
