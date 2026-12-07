/** The Free adventures balance is read again when the account server says credits changed, and not for other topics. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readsBalance } from '../renderer/allowanceStatus.js';

test('a credits change, or a change of unknown scope, reads the balance again', () => {
  assert.equal(readsBalance(['credits']), true, 'a purchase or grant names the credits topic');
  assert.equal(readsBalance(['entitlements', 'credits']), true, 'a change can name several topics at once');
  assert.equal(readsBalance(null), true, 'null means read everything, so the balance is read too');
});

test('changes to other topics leave the balance alone', () => {
  assert.equal(readsBalance(['entitlements']), false);
  assert.equal(readsBalance(['devices', 'sign-ins']), false);
  assert.equal(readsBalance([]), false, 'an empty change names nothing that moved the balance');
});
