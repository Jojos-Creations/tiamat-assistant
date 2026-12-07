/** addons/assistant/act/company-prices.ts: every model another company's key runs on has a price, and its spend counts against a limit. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COMPANY_MODELS, companyCostNano, companyRunLimitNano, pickPricedModel, pricedModel } from '../act/company-prices.js';
import { PRICES, runSpendLimitNano } from '../act/cost.js';
import { RunSpend } from '../main/electron/act-run-spend.js';

test('every row has a positive price, an id no other company uses, and none of them is a funded Claude model', () => {
  const ids = Object.values(COMPANY_MODELS).flatMap((rows) => rows.map((r) => r.id));
  assert.equal(new Set(ids).size, ids.length, 'one id per row');
  for (const [company, rows] of Object.entries(COMPANY_MODELS)) {
    assert.ok(rows.length > 0, company);
    for (const r of rows) {
      assert.ok(r.input > 0 && r.output > 0 && r.cachedInput > 0, r.id);
      assert.ok(r.cachedInput <= r.input, `${r.id}: a cached token never costs more than a fresh one`);
      assert.equal(PRICES[r.id], undefined, `${r.id} must not reach the allowance server's price list`);
    }
  }
});

test('a turn costs its tokens at the published rates, cached input at its own rate', () => {
  // gpt-6-luna: $0.10 in, $0.01 cached, $0.50 out per 1M tokens.
  assert.equal(companyCostNano('gpt-6-luna', { inputTokens: 1_000_000, outputTokens: 0 }), 100_000_000);
  assert.equal(companyCostNano('gpt-6-luna', { inputTokens: 0, outputTokens: 1_000_000 }), 500_000_000);
  assert.equal(companyCostNano('gpt-6-luna', { inputTokens: 0, outputTokens: 0, cacheReadTokens: 1_000_000 }), 10_000_000);
  assert.equal(companyCostNano('not-a-model', { inputTokens: 1, outputTokens: 1 }), null);
});

test("the run limit follows Claude's own rule, and a model with no price has none to spend", () => {
  for (const claude of ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5']) {
    assert.equal(PRICES[claude]!.output * 100_000, runSpendLimitNano(claude), `${claude}: the rule reproduces its limit`);
  }
  assert.equal(companyRunLimitNano('gpt-6-luna'), 50_000_000);
  assert.equal(companyRunLimitNano('not-a-model'), 0);
});

test('a run on another company stops before a turn that would take it past its limit', () => {
  const spend = new RunSpend();
  const turn = { inputTokens: 100_000, outputTokens: 1_000 };
  let turns = 0;
  while (!spend.wouldExceed('gpt-6-luna') && turns < 10_000) {
    spend.add('gpt-6-luna', { ...turn });
    turns++;
  }
  assert.ok(turns > 1 && turns < 10_000, `stopped after ${turns} turns`);
  assert.ok(spend.spentNano <= companyRunLimitNano('gpt-6-luna'));
});

test('the picker takes the first priced row the list offers, the first row when there is no list, and null otherwise', () => {
  assert.equal(pickPricedModel('groq', ['openai/gpt-oss-20b', 'openai/gpt-oss-120b']), 'openai/gpt-oss-120b');
  assert.equal(pickPricedModel('groq', ['llama-4-scout']), null);
  assert.equal(pickPricedModel('openrouter', null), 'openai/gpt-6-luna');
  assert.equal(pricedModel('deepseek-flash')?.images, false);
});
