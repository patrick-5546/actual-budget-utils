import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as api from '@actual-app/api';
import { withTestBudget } from '../actual/test-budget.ts';
import { Llm } from '../llm/llm.ts';
import { readImport } from './import.ts';
import {
  budgetPayees,
  guessPayees,
  inReviewOrder,
  nameFromBudget,
  nameNewPayees,
  namesInUse,
  unnamedPayees,
} from './payee-guesses.ts';

/** An LLM that answers by payee key, reading the prompt as a real one would. */
const answering = (byKey: Record<string, string>) => {
  const prompts: string[] = [];
  const llm = new Llm({
    name: 'Test',
    defaultModel: 'small',
    ask: async (prompt) => {
      prompts.push(prompt);
      const answer: Record<string, string> = {};
      for (const [, id = '', key = ''] of prompt.matchAll(/^- id=(\d+) \| key="([^"]*)"/gm)) {
        const name = byKey[key];
        if (name !== undefined) {
          answer[id] = name;
        }
      }
      return { text: JSON.stringify(answer), inputTokens: 1, outputTokens: 1 };
    },
  });
  return { prompts, llm };
};

const payee = (key: string) => ({ key, descriptions: [`${key} #1`] });
const report = () => {};

test('unnamedPayees groups descriptions by key, without named payees and transfers', () => {
  const chase = [
    'Transaction Date,Post Date,Description,Category,Type,Amount,Memo',
    ...['SHOP #1', 'SHOP #2', 'SHOP #2', 'SHOP #3', 'SHOP #4', 'CAR WASH', 'CAFE'].map(
      (d) => `06/01/2026,06/02/2026,${d},X,Sale,-2.00,`,
    ),
  ].join('\n');
  const ready = readImport([{ name: 'Chase1234_Activity.csv', text: chase }], {
    config: { accounts: { 'chase:1234': 'Card' }, categories: {}, statementInterest: {} },
    payees: new Map([['CAR WASH', 'Sparkle']]),
  });
  assert.deepEqual(unnamedPayees(ready), [
    { key: 'SHOP', descriptions: ['SHOP #1', 'SHOP #2', 'SHOP #3'] },
    { key: 'CAFE', descriptions: ['CAFE'] },
  ]);
  for (const [, rows] of ready.accounts) {
    for (const pending of rows) {
      pending.transferTo = 'Elsewhere';
    }
  }
  assert.deepEqual(unnamedPayees(ready), []);
});

test('guesses reuse names, whatever their case, with unclear payees last', async () => {
  const { prompts, llm } = answering({
    'WC*VSO': '',
    ZOO: 'City  Zoo ',
    'CITY ZOO SHOP': 'CITY ZOO',
    WHOLEFDS: 'whole foods',
  });
  const answers = await guessPayees(
    ['WC*VSO', 'ZOO', 'CITY ZOO SHOP', 'WHOLEFDS', 'NO ANSWER'].map(payee),
    llm,
    { existing: ['Whole Foods'], report },
  );
  const guesses = inReviewOrder(answers);
  assert.deepEqual(
    guesses.map((g) => [g.key, g.payee, g.status]),
    [
      ['WHOLEFDS', 'Whole Foods', 'existing'],
      ['CITY ZOO SHOP', 'City Zoo', 'new'],
      ['ZOO', 'City Zoo', 'new'],
      ['WC*VSO', '', 'unclear'],
    ],
  );
  assert.equal(guesses[0]?.description, 'WHOLEFDS #1');
  assert.equal(prompts.length, 1);
  assert.match(prompts[0] ?? '', /^- Whole Foods$/m);
});

test('many payees are asked about in groups that know the names before them', async () => {
  const keys = Array.from({ length: 201 }, (_, i) => `SHOP ${'X'.repeat(i + 1)}`);
  const { prompts, llm } = answering(Object.fromEntries(keys.map((key) => [key, `N ${key}`])));
  assert.equal((await guessPayees(keys.map(payee), llm, { existing: [], report })).length, 201);
  assert.equal(prompts.length, 2);
  assert.doesNotMatch(prompts[0] ?? '', /^- N SHOP X$/m);
  assert.match(prompts[1] ?? '', /^- N SHOP X$/m);
});

test("payees get the name that the budget's transactions agree on", async () => {
  await withTestBudget({ accounts: ['Card', 'Cash'], categories: [] }, async ({ accounts }) => {
    const card = accounts.get('Card') as string;
    const add = (imported_payee: string, payee_name: string) => ({
      date: '2026-06-01',
      amount: -100,
      imported_payee,
      payee_name,
    });
    await api.addTransactions(card, [
      add('MUJI #1 SEATTLE', 'Muji'),
      add('MUJI #2 BELLEVUE', 'Muji'),
      add('WHOLEFDS #7', 'whole foods'),
      // Two names, and one that is only the bank's text.
      add('PAYPAL *1A', 'Knit Shop'),
      add('PAYPAL *2B', 'Bike Parts'),
      add('CAFE #5  SEATTLE', 'Cafe #5 Seattle'),
      add('85C BAKERY 12', '85°C Bakery'),
    ]);
    const toCash = (await api.getPayees()).find((p) => p.transfer_acct === accounts.get('Cash'));
    await api.addTransactions(
      card,
      [{ date: '2026-06-01', amount: -500, imported_payee: 'AUTOPAY', payee: toCash?.id }],
      { runTransfers: true },
    );

    const budget = await budgetPayees();
    const names = namesInUse(['Whole Foods'], budget);
    assert.deepEqual(names, ['85°C Bakery', 'Bike Parts', 'Knit Shop', 'Muji', 'Whole Foods']);
    const { named, others } = nameFromBudget(
      ['MUJI', 'WHOLEFDS', 'PAYPAL', 'CAFE', 'AUTOPAY', 'NEW'].map(payee),
      budget,
      names,
    );
    assert.deepEqual(
      named.map((g) => [g.key, g.payee, g.status]),
      [
        ['MUJI', 'Muji', 'past'],
        ['WHOLEFDS', 'Whole Foods', 'past'],
      ],
    );
    assert.deepEqual(
      others.map((p) => p.key),
      ['PAYPAL', 'CAFE', 'AUTOPAY', 'NEW'],
    );
  });
});

test('new payees are named from the budget, then by the LLM, even if that fails', async () => {
  const { prompts, llm } = answering({ ZOO: 'City Zoo' });
  const options = {
    budget: { names: ['Muji'], byKey: new Map([['MUJI', 'Muji']]) },
    names: ['Muji'],
    unclear: new Set(['WC*VSO']),
  };
  const payees = ['WC*VSO', 'MUJI', 'ZOO', 'NO ANSWER'].map(payee);
  const named = await nameNewPayees(payees, { ...options, withLlm: (fn) => fn(llm) });
  assert.deepEqual(
    named.guesses.map((g) => [g.key, g.payee, g.status]),
    [
      ['ZOO', 'City Zoo', 'new'],
      ['MUJI', 'Muji', 'past'],
    ],
  );
  assert.deepEqual(
    named.unanswered.map((p) => p.key),
    ['WC*VSO', 'NO ANSWER'],
  );
  assert.doesNotMatch(prompts.join(), /key="(MUJI|WC\*VSO)"/);

  const failed = await nameNewPayees(payees, {
    ...options,
    withLlm: () => Promise.reject(new Error('not signed in')),
  });
  assert.equal(failed.error?.message, 'not signed in');
  assert.deepEqual(
    failed.guesses.map((g) => g.key),
    ['MUJI'],
  );
  assert.equal(failed.unanswered.length, 3);
});
