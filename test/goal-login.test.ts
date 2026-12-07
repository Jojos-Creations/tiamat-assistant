/** A test login the goal supplies (addons/assistant/act/goal-login.ts): when it waives the start-of-run login wall, and when it must not. Pure. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isSignupAddress } from '../act/credential-words.js';
import { goalSuppliesLogin, passwordFieldCount, testLoginWaivesWall } from '../act/goal-login.js';
import type { WallDetection } from '../act/walls.js';

const LOGIN_FORM = '<form><input name="u"><input type="password" name="p"><button>Login</button></form>';
const SIGNUP_FORM = '<form><input type="password" name="p"><input type="password" name="p2"></form>';
const wall = (signal: WallDetection['signal']): WallDetection => ({ kind: 'login', reason: 'x', signal });

test('the bench goals that give a login are read as supplying one', () => {
  for (const goal of [
    'Log in with username tomsmith and password SuperSecretPassword! and report the message shown after logging in.',
    'Log in with username demo and password demo, then report the link that now appears in the top right where Login used to be.',
    'Log in with user name tiamat and password pwd and report the status message.',
    'Log in with username standard_user and password secret_sauce, add the cheapest item to the cart.',
    'Sign in as email "tester@example.test", password: "hunter2"',
    'Log in with password hunter2 and username tomsmith.',
    'Use the login: username is tomsmith, password is SuperSecretPassword!',
    'Log in with username: tiamat, and the password is pwd.',
  ]) {
    assert.equal(goalSuppliesLogin(goal), true, goal);
  }
});

test('naming a login without giving one is not supplying it', () => {
  for (const goal of [
    'Find a remote software engineer job posted in the last 24 hours.',
    'Log in to my account and show my orders.',
    'Sign in with your password and report the page title.',
    'Enter the username and password for me.',
    'Report the password reset steps on this page.',
    'Log in with username tomsmith and report the heading.',
    'Use password hunter2 on the site.',
    'What is the minimum password length and username rules on this page?',
    'Email me when the password changes',
    'Find out what the username limit is and what password strength it needs',
    'Check whether the password policy and the username format are described',
    'Report what happens when username is empty and password is empty',
    'Use the login: username is required, password is required',
    '',
  ]) {
    assert.equal(goalSuppliesLogin(goal), false, goal);
  }
  assert.equal(goalSuppliesLogin(undefined), false);
});

test('password fields are counted in the raw HTML', () => {
  assert.equal(passwordFieldCount(LOGIN_FORM), 1);
  assert.equal(passwordFieldCount(SIGNUP_FORM), 2);
  assert.equal(passwordFieldCount('<input type=text>'), 0);
});

const GOAL = 'Log in with username demo and password demo, then report the link.';

test('a login wall is waived only when the goal supplies the login and the page has one password field', () => {
  for (const signal of ['password-form', 'thin', 'login-path'] as const) {
    assert.equal(testLoginWaivesWall(GOAL, wall(signal), LOGIN_FORM), true, signal);
  }
  assert.equal(testLoginWaivesWall('Report the top job.', wall('password-form'), LOGIN_FORM), false, 'no login in the goal');
  assert.equal(testLoginWaivesWall(GOAL, wall('password-form'), SIGNUP_FORM), false, 'two password fields is a sign-up, which still asks');
  assert.equal(testLoginWaivesWall(GOAL, wall('hard-block'), LOGIN_FORM), false, 'a 401/403 block is not a form');
  assert.equal(testLoginWaivesWall(GOAL, { kind: 'challenge', reason: 'x' }, LOGIN_FORM), false, 'a bot challenge is never waived');
  assert.equal(testLoginWaivesWall(GOAL, { kind: 'blocked', reason: 'x' }, LOGIN_FORM), false);
});

test('a registration address is never a login', () => {
  for (const url of ['https://x.example/signup', 'https://x.example/register', 'https://x.example/users/sign_up', 'https://x.example/join', 'https://x.example/account/create-account?next=/']) {
    assert.equal(isSignupAddress(url), true, url);
    assert.equal(testLoginWaivesWall(GOAL, wall('password-form'), LOGIN_FORM, url), false, url);
  }
  for (const url of ['https://x.example/login', 'https://x.example/', 'https://x.example/registry-of-deeds', 'not a url', undefined]) {
    assert.equal(isSignupAddress(url), false, String(url));
  }
  assert.equal(testLoginWaivesWall(GOAL, wall('password-form'), LOGIN_FORM, 'https://x.example/login'), true);
});
