/**
 * Private pages: a page that reads as banking, health, tax or insurance has its amounts, names, account numbers,
 * addresses, birthdays and contact details hidden from the Assistant (text and pictures), unless the person shows that
 * page for the task. Ordinary pages are read as before. Electron-free.
 */

import './hostFixture.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { WebContents } from 'electron';
import {
  hidePrivateDigest,
  hidePrivateText,
  namesIn,
  privateRules,
  privateKindOf,
  privatePageKey,
  privateRulesFor,
  withNamesFrom,
} from '../act/private-page.js';
import { textIsPii } from '../main/electron/cdp-redact.js';
import { buildScanScript } from '../main/electron/redact-scan-script.js';
import { reportHumanAction, startRun } from '../main/electron/act-service.js';
import { PRIVATE_NO_SCREENSHOT, showPrivatePage } from '../main/electron/act-private.js';
import { readOpenPages } from '../main/electron/act-open-pages.js';
import type { RunDeps, RunProgress } from '../main/electron/act-run-types.js';
import type { ActionDigest, AgentAction } from '../act/types.js';

const BANK_TEXT =
  'Welcome back, Sam Rivera. Checking ••4421 Available balance $2,318.04. Recent transactions: PG&E payment −$142.18. ' +
  'Transfer to Ana Lopez -$60.00. Zelle from Ana 25.00 USD. Mailing address 1234 Oak Grove Ave, Apt 5, Chico, CA 95927. ' +
  'Date of birth: 04/12/1980. Member #889123. Call (530) 555-0101 or sam.r@example.com.';

const bankPage = (url = 'https://bank.example/accounts'): ActionDigest => ({
  url,
  title: 'Accounts',
  excerpt: BANK_TEXT,
  outline: ['Hi Sam', 'Statements'],
  elements: [
    { ref: 'e1', role: 'link', name: 'Statements', visible: true, enabled: true },
    { ref: 'e2', role: 'textbox', name: 'Full name', value: 'Sam Rivera', visible: true, enabled: true },
    { ref: 'e3', role: 'row', name: 'PG&E', row: 'Nov 3 | PG&E | −$142.18', visible: true, enabled: true },
  ],
});

const shopPage = (): ActionDigest => ({
  url: 'https://shop.example/cart',
  title: 'Your cart',
  excerpt: 'Pay with your bank account or card. Desk lamp $19.99. Call (530) 555-0199. Ships from 1234 Oak Grove Ave.',
  elements: [{ ref: 'e1', role: 'button', name: 'Check out for $19.99', visible: true, enabled: true }],
});

test('a page reads as private from two different signs of one kind, never from one', () => {
  assert.equal(privateKindOf(BANK_TEXT + ' Statements'), 'bank');
  assert.equal(privateKindOf('Your lab results are ready. Prescriptions: 2 refills left. Message your care team.'), 'health');
  assert.equal(privateKindOf('Download your W-2. Year-to-date gross pay and withholding.'), 'tax');
  assert.equal(privateKindOf('Policy number on file. File a claim. Your deductible.'), 'insurance');
  assert.equal(privateKindOf(shopPage().excerpt), null, 'a shop that mentions a bank account once is ordinary');
  assert.equal(privateKindOf('Weather for Chico. Sunny, 72 degrees.'), null);
});

test('a private page hides amounts, names, account numbers, addresses, birthdays, phones and emails from the model', () => {
  const rules = privateRulesFor(bankPage())!;
  assert.equal(rules.kind, 'bank');
  const shown = hidePrivateDigest(bankPage(), rules);
  for (const secret of ['Sam', 'Rivera', 'Ana', 'Lopez', '2,318.04', '142.18', '60.00', '25.00', '4421', 'Oak Grove', '95927', '04/12/1980', '889123', '555-0101', 'sam.r@example.com']) {
    assert.ok(!JSON.stringify(shown).includes(secret), `${secret} is hidden`);
  }
  assert.match(shown.excerpt, /^\[This looks like a bank page, so its money amounts, names/);
  assert.match(shown.excerpt, /Welcome back, \[name\]\. Checking \[number\] Available balance \[amount\]\./);
  assert.match(shown.excerpt, /PG&E payment \[amount\]/, 'a company name is not a person and stays readable');
  assert.match(shown.excerpt, /Date of birth: \[birthday\]/);
  assert.deepEqual(shown.outline, ['Hi [name]', 'Statements']);
  assert.equal(shown.elements[1]!.value, '[hidden]', 'a personal field keeps its value to itself');
  assert.equal(shown.elements[2]!.row, 'Nov 3 | PG&E | [amount]');
  assert.equal(shown.elements[0]!.name, 'Statements', 'what to click stays readable');
  assert.deepEqual(shown.elements.map((e) => e.ref), ['e1', 'e2', 'e3'], 'refs are untouched, so actions still land');
});

test('an ordinary page is read exactly as before, prices, phones and addresses included', () => {
  assert.equal(privateRulesFor(shopPage()), null);
});

test('names come from what labels them, and labelled names are hidden wherever else they appear', () => {
  assert.deepEqual(namesIn('Hi Sam. Payee: Dr. Priya Shah. Transfer to Savings.').sort(), ['Priya', 'Priya Shah', 'Sam', 'Shah']);
  const rules = privateRulesFor({ title: '', excerpt: 'Account holder: Maria Gómez. Statements. Available balance $5.00', elements: [] })!;
  assert.equal(hidePrivateText('Maria sent it. Gómez too.', rules), '[name] sent it. [name] too.');
  // A section read later can label a name the page's first read did not.
  const more = withNamesFrom(rules, 'Joint owner: Lee Park');
  assert.equal(hidePrivateText('Lee Park and Maria', more), '[name] and [name]');
});

test('names in capitals, with apostrophes, as Last, First, or in lower case after a greeting are hidden', () => {
  const text = "Account holder: SAM RIVERA. Patient: O'Neil, Mary. Hi sam. Member Services. Provider Directory. Hi there.";
  const rules = privateRules('bank', text);
  assert.equal(
    hidePrivateText(text + ' Sam and MARY wrote.', rules),
    'Account holder: [name]. Patient: [name], [name]. Hi [name]. Member Services. Provider Directory. Hi there. [name] and [name] wrote.',
  );
});

test('lower-case names after a greeting, and identifiers that start with letters, are hidden', () => {
  const text = 'Hello sam rivera. Hi, how are you. Dear valued customer, welcome.';
  assert.equal(hidePrivateText(text + ' Rivera called.', privateRules('health', text)), 'Hello [name]. Hi, how are you. Dear valued customer, welcome. [name] called.');
  const ids = 'Member ID: XYZ123456789. Medicare number 1EG4-TE5-MK73. Policy no. HO3-0042-17. Driver license D1234567. Account number: 4421. Visa 4421.';
  const rules = privateRules('insurance', ids);
  assert.equal(hidePrivateText(ids, rules), 'Member ID: [number]. Medicare number [number]. Policy no. [number]. Driver license [number]. Account number: [number]. Visa [number].');
  assert.equal(hidePrivateText('Form W-2 and 1099. COVID-19. Claim 2 of 3.', rules), 'Form W-2 and 1099. COVID-19. Claim 2 of 3.', 'short codes stay readable');
  assert.equal(textIsPii('XYZ123456789', rules.patterns), true, 'and in pictures');
  assert.equal(textIsPii('Visa 4421', rules.patterns), true, 'a labelled number too');
  assert.equal(textIsPii('Member ID: xyz123456789', rules.patterns), true, 'in lower case');
  assert.equal(hidePrivateText('Licence no. B1234-56789-01234. Order B123.', rules), 'Licence no. [number]. Order B123.', 'whole, and short codes stay');
  const greet = 'Hi sam your balance is ready. Dear policyholder, Hey look, Medicare 1EG4 TE5 MK73. Account statements 2024. Member since 2019.';
  assert.equal(hidePrivateText(greet, privateRules('bank', greet)), 'Hi [name] your balance is ready. Dear policyholder, Hey look, Medicare [number]. Account statements 2024. Member since 2019.');
});

test('amounts with cents and no currency sign are hidden, with a minus, and without a thousands comma', () => {
  const page: ActionDigest = {
    url: 'https://bank.example/a',
    title: 'Checking',
    excerpt: 'Checking account ••4421. Available balance 2318.04. Recent transactions: 11/02 GROCERY -45.00. 11/03 DIRECT DEPOSIT 1500.00.',
    elements: [{ ref: 'r', role: 'row', name: 'GROCERY', row: '11/02 GROCERY -45.00 2273.04', visible: true, enabled: true }],
  };
  const rules = privateRulesFor(page)!;
  const shown = hidePrivateDigest(page, rules);
  for (const amount of ['2318.04', '45.00', '1500.00', '2273.04']) assert.ok(!JSON.stringify(shown).includes(amount), `${amount} is hidden`);
  assert.equal(shown.elements[0]!.row, '11/02 GROCERY [amount] [amount]', 'the date stays readable');
  assert.equal(hidePrivateText('Ending balance 10432.18. -1,234.56. Version 1.2.34.', rules), 'Ending balance [amount]. [amount]. Version 1.2.34.');
  assert.equal(textIsPii('-45.00', rules.patterns), true, 'and in pictures');
});

test('whole-number amounts after a money word, and amount fields, are hidden; dates and plain counts are not', () => {
  const rules = privateRules('bank', '');
  assert.equal(
    hidePrivateText('Balance 2,318. Balance: 2318. Amount due 500. Payment due 11/30. Credit limit 5,000. Page 2 of 3.', rules),
    'Balance [amount]. Balance: [amount]. Amount due [amount]. Payment due 11/30. Credit limit [amount]. Page 2 of 3.',
  );
  const page = { ...bankPage(), elements: [{ ref: 'a', role: 'textbox', name: 'Payment amount', value: '1500', visible: true, enabled: true }] };
  assert.equal(hidePrivateDigest(page, privateRulesFor(page)!).elements[0]!.value, '[hidden]');
  assert.equal(textIsPii('Balance: 2318', rules.patterns), true, 'and in pictures');
});

test('the picture rules black out a private page\'s amounts and names, and only on a private page', () => {
  const rules = privateRulesFor(bankPage())!;
  assert.equal(textIsPii('$2,318.04'), false, 'negative control: an amount alone is not blacked out on an ordinary page');
  assert.equal(textIsPii('$2,318.04', rules.patterns), true);
  assert.equal(textIsPii('Ana Lopez', rules.patterns), true);
  assert.equal(textIsPii('Statements', rules.patterns), false);
  const script = buildScanScript({ x: 0, y: 0, width: 10, height: 10 }, undefined, rules.patterns);
  assert.match(script, /const EXTRA_RES = \[new RegExp\(/);
  assert.match(buildScanScript({ x: 0, y: 0, width: 10, height: 10 }), /const EXTRA_RES = \[\];/);
  // The page script must parse: build its function without running it (it needs a DOM).
  assert.doesNotThrow(() => new Function(script));
});

test('a page shown for the task is keyed without its #fragment', () => {
  assert.equal(privatePageKey('https://bank.example/a#top'), 'https://bank.example/a');
  assert.equal(privatePageKey('https://bank.example/a'), 'https://bank.example/a');
});

const FAKE_WC = {} as unknown as WebContents;

test('a run hides a private page from the model, tells the person, and shows it from the next step once the person says so', async () => {
  const seen: ActionDigest[] = [];
  const proposals: AgentAction[] = [{ type: 'scroll', value: 'down' }, { type: 'scroll', value: 'down' }, { type: 'done', value: 'ok' }];
  const deps: RunDeps = {
    openTarget: () => ({ webContents: FAKE_WC, shared: false }),
    navigate: async () => {},
    buildDigest: async () => bankPage('https://bank.example/accounts#recent'),
    proposeAction: async (_goal, digest) => {
      seen.push(digest);
      if (seen.length === 1) {
        // A human types on the private page while it is hidden: the model's history never gets what they typed.
        reportHumanAction({ type: 'fill', ref: 'e2', value: 'Sam Rivera, 1234 Oak Grove Ave' });
        showPrivatePage('https://bank.example/accounts');
      }
      return proposals[seen.length - 1]!;
    },
    executeAction: async () => {},
    destroy: () => {},
  };
  const progress: RunProgress[] = [];
  const histories: AgentAction[][] = [];
  const result = await startRun('what is my balance', 'https://bank.example/accounts', (p) => progress.push(p), {
    ...deps,
    proposeAction: async (goal, digest, history, opts) => (histories.push([...history]), deps.proposeAction(goal, digest, history, opts)),
  });
  assert.equal(result, 'done');
  assert.ok(!seen[0]!.excerpt.includes('2,318.04') && seen[0]!.excerpt.includes('[amount]'), 'the first step is hidden');
  assert.ok(seen[1]!.excerpt.includes('2,318.04'), 'after the person shows the page, the next step reads it');
  const human = histories[1]!.find((a) => a.actor === 'human')!;
  assert.equal(human.value, '[hidden]');
  const first = progress.find((p) => p.turn === 1 && p.action)!;
  assert.deepEqual(first.digestSummary.private, { kind: 'bank', shown: false, title: 'Accounts' });
  assert.equal(first.digestSummary.title, 'Accounts');
  const second = progress.find((p) => p.turn === 2 && p.action)!;
  assert.deepEqual(second.digestSummary.private, { kind: 'bank', shown: true });

  // A new run starts hidden again: the choice lasts one task.
  seen.length = 0;
  await startRun('g', 'https://bank.example/accounts', () => {}, { ...deps, proposeAction: async (_g, digest) => (seen.push(digest), { type: 'done', value: 'ok' }) });
  assert.ok(seen[0]!.excerpt.includes('[amount]'), 'the next task hides the page again');

  // Negative control: an ordinary page goes to the model unchanged, with no private mark.
  seen.length = 0;
  const plain: RunProgress[] = [];
  await startRun('g', 'https://shop.example/cart', (p) => plain.push(p), { ...deps, buildDigest: async () => shopPage(), proposeAction: async (_g, digest) => (seen.push(digest), { type: 'done', value: 'ok' }) });
  assert.deepEqual(seen[0], shopPage());
  assert.ok(plain.every((p) => !p.digestSummary.private));
});

test('a private page open beside the task is read with its private parts hidden', async () => {
  const other = { id: 'other' } as unknown as WebContents;
  const text = await readOpenPages([other], async () => bankPage(), { goal: 'g', allowSecrets: false, ticked: [other] });
  assert.ok(text && text.includes('[amount]') && !text.includes('2,318.04'));
  const shop = await readOpenPages([other], async () => shopPage(), { goal: 'g', allowSecrets: false, ticked: [other] });
  assert.ok(shop?.includes('$19.99'), 'negative control: an ordinary open page keeps its prices');
});

test('the task shows the private note while it is on a hidden private page the person has not answered', async () => {
  const { privateNoteOf } = await import('../renderer/assistant/PrivateNote.js');
  const step = (url: string, priv?: { kind: 'bank'; shown: boolean }) => ({ runId: 'r', turn: 1, digestSummary: { url, title: '', elementCount: 0, ...(priv ? { private: priv } : {}) } });
  const run = (receipt: ReturnType<typeof step>[], extra = {}) =>
    ({ id: 1, uid: 'u', panelId: 'p', goal: 'g', startUrl: '', receipt, phase: 'browsing', wall: null, lastWall: null, mode: 'fast', pins: [], ...extra }) as never;
  assert.deepEqual(privateNoteOf(run([step('https://bank.example/a#x', { kind: 'bank', shown: false })])), { url: 'https://bank.example/a#x', kind: 'bank' });
  assert.equal(privateNoteOf(run([step('https://bank.example/a', { kind: 'bank', shown: true })])), null, 'shown');
  assert.equal(privateNoteOf(run([step('https://bank.example/a', { kind: 'bank', shown: false })]), ['https://bank.example/a']), null, 'answered');
  assert.equal(privateNoteOf(run([step('https://bank.example/a', { kind: 'bank', shown: false }), step('https://shop.example/')])), null, 'left the private page');
  assert.equal(privateNoteOf(run([step('https://bank.example/a', { kind: 'bank', shown: false })], { phase: 'done' })), null, 'the task ended');
});

test('a hidden private page offers no look and sends no screenshot, since patterns cannot read a picture', async () => {
  const base: RunDeps = {
    openTarget: () => ({ webContents: FAKE_WC, shared: false }),
    navigate: async () => {},
    buildDigest: async () => bankPage(),
    proposeAction: async () => ({ type: 'done', value: 'ok' }),
    executeAction: async () => {},
    destroy: () => {},
  };
  const withChart = async (): Promise<ActionDigest> => ({ ...bankPage(), elements: [...bankPage().elements, { ref: 'p1', role: 'image', name: 'Balance chart', visible: true, enabled: true }] });
  const lookRun = async (show: boolean) => {
    const looks: unknown[] = [];
    const offered: boolean[] = [];
    let turn = 0;
    await startRun('g', 'https://bank.example/accounts', () => {}, {
      ...base,
      buildDigest: withChart,
      proposeAction: async (_g, _d, _h, opts) => {
        offered.push(opts?.canLook === true);
        if (show && turn === 0) showPrivatePage('https://bank.example/accounts');
        return turn++ < (show ? 1 : 0) ? { type: 'scroll', value: 'down' } : turn === (show ? 2 : 1) ? { type: 'look', ref: 'p1' } : { type: 'done', value: 'ok' };
      },
      look: async (_t, _d, _r, extra) => (looks.push(extra), { ok: false, error: 'none' }),
    });
    return { looks, offered };
  };
  const hidden = await lookRun(false);
  assert.deepEqual(hidden.looks, [], 'no look is taken on a hidden private page');
  assert.equal(hidden.offered[0], false, 'and none is offered');
  const shown = await lookRun(true);
  assert.equal(shown.looks.length, 1, 'negative control: once the person shows the page, a look is taken');
  assert.equal(shown.looks[0], undefined, 'with nothing extra to black out');

  // The last step was on an ordinary page and moved to a bank page: no screenshot, and the person is not asked for one.
  const stuck = async (pages: ActionDigest[]) => {
    let reads = 0;
    let asked = 0;
    const captured: unknown[] = [];
    const progress: RunProgress[] = [];
    await startRun('g', 'https://bank.example/', (p) => progress.push(p), {
      ...base,
      buildDigest: async () => pages[Math.min(reads++, pages.length - 1)]!,
      proposeAction: async () => ({ type: 'stuck' }),
      checkScreenshotPermission: async () => (asked++, true),
      captureAnnotatedScreenshot: async (_t, _d, extra) => (captured.push(extra), { base64: 'eA==', labels: [] }),
      proposeActionWithScreenshot: async () => ({ type: 'stuck' }),
    });
    return { asked, captured, progress };
  };
  const toBank = await stuck([shopPage(), bankPage()]);
  assert.equal(toBank.asked, 0);
  assert.deepEqual(toBank.captured, []);
  assert.equal(toBank.progress.at(-1)!.error, PRIVATE_NO_SCREENSHOT);
  assert.deepEqual(toBank.progress.at(-1)!.digestSummary.private, { kind: 'bank', shown: false, title: 'Accounts' });
  const toShop = await stuck([bankPage(), shopPage()]);
  assert.deepEqual(toShop.captured, [undefined], 'negative control: leaving the bank page for a shop, the screenshot is taken as before');
});

test('the consent guard judges a control by its own name, even where name hiding changed it for the model', async () => {
  const page: ActionDigest = { ...bankPage(), excerpt: `${BANK_TEXT} Hi Accept.`, elements: [{ ref: 'c1', role: 'button', name: 'Accept all', visible: true, enabled: true }] };
  const executed: AgentAction[] = [];
  const seen: ActionDigest[] = [];
  const histories: (string | undefined)[] = [];
  let i = 0;
  await startRun('g', page.url, () => {}, {
    openTarget: () => ({ webContents: FAKE_WC, shared: false }),
    navigate: async () => {},
    buildDigest: async () => page,
    proposeAction: async (_g, digest, _h, opts) => (seen.push(digest), histories.push(opts?.lastError), i++ === 0 ? { type: 'click', ref: 'c1' } : { type: 'done', value: 'ok' }),
    executeAction: async (_t, action) => void executed.push(action),
    destroy: () => {},
    consentContext: async () => ({ text: 'We use cookies to personalise content and ads.', controls: ['Accept all', 'Reject all'] }),
    acceptCookiesWhenNeeded: () => false,
  });
  assert.equal(seen[0]!.elements[0]!.name, '[name] all', 'the model sees the hidden name');
  const doctor = { ...page, excerpt: BANK_TEXT, outline: ['Find a Doctor'] };
  assert.equal(hidePrivateDigest(doctor, privateRulesFor(doctor)!).elements[0]!.name, 'Accept all', 'a label does not reach across a line onto a control');
  assert.deepEqual(executed, [], 'the guard still refused the accept');
  assert.ok(histories[1] && !histories[1].includes('Accept'), 'and its reason reaches the model hidden');
});

test('a failed action\'s error, built from the page\'s own text, reaches the model hidden', async () => {
  const errors: (string | undefined)[] = [];
  let i = 0;
  await startRun('g', 'https://bank.example/accounts', () => {}, {
    openTarget: () => ({ webContents: FAKE_WC, shared: false }),
    navigate: async () => {},
    buildDigest: async () => bankPage(),
    proposeAction: async (_g, _d, _h, opts) => (errors.push(opts?.lastError), i++ === 0 ? { type: 'click', ref: 'e1' } : { type: 'done', value: 'ok' }),
    executeAction: async () => {
      throw new Error('select: no option matches "Checking"; the options are: "TOTAL CHECKING ...4421 - $2,318.04" | "Sam Rivera Joint ...7710 - $88.00"');
    },
    destroy: () => {},
  });
  assert.equal(errors[1], 'select: no option matches "Checking"; the options are: "TOTAL CHECKING [number] [amount]" | "[name] Joint [number] [amount]"');
  const labels = 'Taxpayer: Jordan Lee. Name on card: Ana Ruiz. Cardmember Bo Chen. Insured drivers: Jordan Lee, Alex Kim. Customer Service.';
  assert.equal(hidePrivateText(labels, privateRules('tax', labels)), 'Taxpayer: [name]. Name on card: [name]. Cardmember [name]. Insured drivers: [name], [name] [name]. Customer Service.');
});

test('the next task is told a hidden private page by the title the Assistant read, not its real one', async () => {
  const { recentRunsBefore } = await import('../renderer/recentRuns.js');
  const page = { ...bankPage(), title: 'Sam Rivera - Checking ••4421' };
  const progress: RunProgress[] = [];
  await startRun('g', page.url, (p) => progress.push(p), {
    openTarget: () => ({ webContents: FAKE_WC, shared: false }),
    navigate: async () => {},
    buildDigest: async () => page,
    proposeAction: async () => ({ type: 'done', value: 'ok' }),
    executeAction: async () => {},
    destroy: () => {},
  });
  assert.equal(progress.at(-1)!.digestSummary.title, page.title, 'the person\'s side keeps the real title');
  const run = { id: 1, uid: 'u', panelId: 'p', goal: 'g', startUrl: page.url, receipt: progress, phase: 'done', wall: null, lastWall: null, mode: 'fast', pins: [] } as never;
  assert.equal(recentRunsBefore([run])[0]!.title, '[name] - Checking [number]');
  const plain = { ...(run as object), receipt: [{ turn: 1, digestSummary: { url: 'https://shop.example/', title: 'Desk lamp', elementCount: 1 } }] } as never;
  assert.equal(recentRunsBefore([plain])[0]!.title, 'Desk lamp', 'negative control: an ordinary page keeps its title');
});
