import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as api from '@actual-app/api';
import { withTestBudget } from '../actual/test-budget.ts';
import { Llm } from '../llm/llm.ts';
import { findUncategorized, guessCategories, saveCategories } from './category-guesses.ts';

/** An LLM that answers by payee, reading the prompt as a real one would. */
const answering = (byPayee: Record<string, string>) => {
  const prompts: string[] = [];
  const llm = new Llm({
    name: 'Test',
    defaultModel: 'small',
    ask: async (prompt) => {
      prompts.push(prompt);
      const rows = [...prompt.matchAll(/^- id=(\S+) .*? payee="([^"]*)"/gm)];
      const answer = Object.fromEntries(
        rows.map(([, id, payee = '']) => [id, byPayee[payee] ?? '']),
      );
      return { text: JSON.stringify(answer), inputTokens: 1, outputTokens: 1 };
    },
  });
  return { prompts, withLlm: <T>(fn: (llm: Llm) => Promise<T>) => fn(llm) };
};

test('guesses are found, made and saved', async () => {
  await withTestBudget(
    { accounts: ['Card'], categories: ['Groceries', 'Travel'] },
    async ({ accounts, categories }) => {
      const card = accounts.get('Card') as string;
      const add = (date: string, amount: number, payee_name: string, more = {}) => ({
        date,
        amount,
        payee_name,
        ...more,
      });
      await api.addTransactions(card, [
        add('2026-06-01', -10_000, 'Hotel', { category: categories.get('Travel') }),
        add('2026-06-01', -300, 'Fee', { imported_payee: 'FOREIGN TRANSACTION FEE' }),
        add('2026-06-02', -500, 'Grocer', { notes: 'snacks' }),
        add('2026-06-03', 500, 'Grocer'),
        add('2026-06-04', -700, 'Mystery'),
        add('2026-06-05', -800, 'Oddity'),
      ]);
      // Not one to guess, but its purchases' fees and refunds still get it.
      await api.updateCategory(categories.get('Travel') as string, { hidden: true });
      const found = await findUncategorized();
      assert.ok(found.categories.includes('Groceries') && !found.categories.includes('Travel'));
      assert.equal(found.transactions.length, 5);
      assert.equal(found.all.length, 6);
      assert.equal((await findUncategorized('2026-06-04')).transactions.length, 2);

      const messages: string[] = [];
      const { prompts, withLlm } = answering({ Grocer: 'Groceries', Oddity: 'Not A Category' });
      const guesses = await guessCategories(found, {
        withLlm,
        hints: 'Snacks are Groceries',
        report: (message) => messages.push(message),
      });
      assert.match(prompts[0] ?? '', /Snacks are Groceries/);
      assert.ok(messages.some((m) => m.includes('ignoring "Not A Category"')));
      const byDate = guesses
        .map(({ transaction: t, category, review, why }) => [t.date, category, review, why])
        .sort();
      assert.deepEqual(byDate, [
        ['2026-06-01', 'Travel', false, 'fee on 2026-06-01 Hotel'],
        ['2026-06-02', 'Groceries', true, ''],
        ['2026-06-03', 'Groceries', true, 'refund of 2026-06-02 Grocer'],
        ['2026-06-04', undefined, true, ''],
        ['2026-06-05', undefined, true, ''],
      ]);

      // Someone categorizes the refund by hand while the LLM works.
      const refund = guesses.find((g) => g.transaction.date === '2026-06-03')?.transaction.id;
      await api.updateTransaction(refund as string, { category: categories.get('Travel') });
      const saved = await saveCategories(
        guesses.flatMap(({ transaction, category, review }) =>
          category ? [{ id: transaction.id, category, tag: review }] : [],
        ),
      );
      assert.equal(saved, 2);
      const after = (await api.getTransactions(card, '2026-06-01', '2026-06-30'))
        .filter((t) => t.amount !== -10_000)
        .map((t) => [t.date, t.category ?? null, t.notes ?? null])
        .sort();
      assert.deepEqual(after, [
        ['2026-06-01', categories.get('Travel'), null],
        ['2026-06-02', categories.get('Groceries'), 'snacks #ai-guess'],
        ['2026-06-03', categories.get('Travel'), null],
        ['2026-06-04', null, null],
        ['2026-06-05', null, null],
      ]);
    },
  );
});

test('the LLM is not started when purchases answer everything', async () => {
  const purchase = {
    id: 'a',
    date: '2026-06-01',
    account: 'Card',
    amount: -500,
    payee: 'Grocer',
    importedPayee: '',
    notes: '',
    category: 'Groceries',
  };
  const refund = { ...purchase, id: 'b', date: '2026-06-02', amount: 500, category: null };
  const [guess] = await guessCategories(
    { transactions: [refund], all: [purchase, refund], categories: ['Groceries'] },
    { withLlm: () => assert.fail('started'), report: () => {} },
  );
  assert.deepEqual([guess?.category, guess?.review], ['Groceries', true]);
});
