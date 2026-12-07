/**
 * act/ai-keys.ts: whose key a paste is, the check call, and redaction. Sample keys are built at run time from an
 * obvious filler so no file here looks like a real secret to a scanner.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AI_COMPANIES, EXACT_SHAPES, checkAiKey, detectCompany, isAdminKey, pickModel, redactAiKeys } from '../act/ai-keys.js';

const fill = (n: number) => 'x'.repeat(n);
const anthropic = `sk-ant-api03-${fill(93)}AA`;

test('every prefix names its company, and a key with no known shape names none', () => {
  const rows: Array<[string, string[]]> = [
    [anthropic, ['anthropic']],
    [`sk-or-v1-${fill(64)}`, ['openrouter']],
    [`sk-proj-${fill(40)}`, ['openai']],
    [`sk-svcacct-${fill(40)}`, ['openai']],
    [`AIza${fill(35)}`, ['gemini']],
    [`gsk_${fill(52)}`, ['groq']],
    [`xai-${fill(80)}`, ['xai']],
    [`sk-${fill(48)}`, ['openai', 'deepseek', 'moonshot']],
    [`  ${anthropic}\n`, ['anthropic']],
    [`hello-${fill(40)}`, []],
    ['', []],
    // Negative controls: the prefix must start the key, not appear inside it.
    [`key sk-ant-${fill(40)}`, []],
    [`aiza${fill(35)}`, []],
  ];
  for (const [key, want] of rows) assert.deepEqual(detectCompany(key), want, key.slice(0, 12));
});

test('an Anthropic or OpenRouter key never falls through to the bare sk- row', () => {
  assert.deepEqual(detectCompany(`sk-ant-${fill(20)}`), ['anthropic']);
  assert.deepEqual(detectCompany(`sk-or-${fill(20)}`), ['openrouter']);
});

test('admin keys are recognised so they can be refused', () => {
  assert.equal(isAdminKey(`sk-ant-admin01-${fill(93)}AA`), true);
  assert.equal(isAdminKey(`sk-admin-${fill(40)}`), true);
  assert.equal(isAdminKey(anthropic), false);
  assert.equal(isAdminKey(`sk-proj-${fill(40)}`), false);
});

test("gitleaks' exact shapes accept a whole key and refuse a cut one", () => {
  const shape = (c: string) => EXACT_SHAPES.find((s) => s.company === c)!.pattern;
  assert.equal(shape('anthropic').test(anthropic), true);
  assert.equal(shape('anthropic').test(anthropic.slice(0, -3)), false);
  assert.equal(shape('gemini').test(`AIza${fill(35)}`), true);
  assert.equal(shape('gemini').test(`AIza${fill(34)}`), false);
  assert.equal(shape('openai').test(`sk-proj-${fill(74)}T3BlbkFJ${fill(74)}`), true);
  assert.equal(shape('openai').test(`sk-proj-${fill(74)}${fill(74)}`), false);
});

test('redaction hides every key shape and leaves ordinary words alone', () => {
  const text = `failed with ${anthropic} and AIza${fill(35)}, gsk_${fill(30)}; the sk-ant- prefix and task-runner stay`;
  const out = redactAiKeys(text);
  assert.equal(out.includes(fill(30)), false, out);
  assert.equal((out.match(/\[key hidden\]/g) ?? []).length, 3);
  assert.match(out, /the sk-ant- prefix and task-runner stay/);
});

test('every company has a check on https, and every company but Claude a priced model to run on', () => {
  for (const c of AI_COMPANIES) {
    const { url, headers } = c.check('k');
    if (c.local) {
      assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\//, `${c.id} is asked on loopback only`);
      assert.deepEqual(headers, {}, `${c.id} is sent no key`);
      continue;
    }
    assert.match(url, /^https:\/\//, c.id);
    assert.ok(Object.values(headers).some((v) => v.includes('k')), `${c.id} sends the key`);
    assert.ok(pickModel(c.id, null), c.id);
  }
});

function respond(status: number, body: unknown = {}): typeof fetch {
  return (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;
}

test('a check that the company accepts returns its model ids', async () => {
  const seen: string[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    seen.push(`${String(url)} ${(init?.headers as Record<string, string>).authorization}`);
    return new Response(JSON.stringify({ data: [{ id: 'gpt-5-mini' }, { id: 'gpt-5.1-mini' }] }), { status: 200 });
  }) as typeof fetch;
  const result = await checkAiKey('openai', 'k1', fetchImpl);
  assert.deepEqual(result, { ok: true, models: ['gpt-5-mini', 'gpt-5.1-mini'] });
  assert.deepEqual(seen, ['https://api.openai.com/v1/models Bearer k1']);
});

test('a refused key, a Google 400, a server error and no network each say so without the key', async () => {
  const refused = await checkAiKey('groq', 'secret-k', respond(401));
  assert.deepEqual(refused, { ok: false, reason: 'rejected', message: "Groq didn't accept that key." });
  assert.equal((await checkAiKey('gemini', 'secret-k', respond(400))).ok, false);
  assert.equal((await checkAiKey('gemini', 'secret-k', respond(400)) as { reason: string }).reason, 'rejected');
  const broken = await checkAiKey('openai', 'secret-k', respond(500));
  assert.equal((broken as { reason: string }).reason, 'error');
  const offline = await checkAiKey('xai', 'secret-k', (async () => {
    throw new TypeError('fetch failed');
  }) as typeof fetch);
  assert.equal((offline as { reason: string }).reason, 'unreachable');
  for (const r of [refused, broken, offline]) assert.equal(JSON.stringify(r).includes('secret-k'), false);
});

test("the model is the first priced one the company's own list offers, and none when it offers no priced one", () => {
  assert.equal(pickModel('openai', ['gpt-6.1-terra', 'gpt-5-mini', 'gpt-6-luna']), 'gpt-6-luna');
  assert.equal(pickModel('openai', ['gpt-6.1-terra', 'gpt-7-mystery']), 'gpt-6.1-terra');
  assert.equal(pickModel('gemini', ['gemini-9-flash']), null, 'a model with no price is never picked');
  assert.equal(pickModel('openai', []), null);
  assert.equal(pickModel('openrouter', ['anything']), 'openai/gpt-6-luna', "OpenRouter's check lists no models");
  assert.equal(pickModel('anthropic', []), 'claude-haiku-5-5');
});
