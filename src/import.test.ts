import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as api from '@actual-app/api';
import { withTestBudget } from './actual/test-budget.ts';
import {
  applyImport,
  type ImportResult,
  planImport,
  readImport,
  touchedInterestAccounts,
} from './import.ts';

const config = {
  accounts: { 'chase:1234': 'Card', 'chase:5678': 'Gift Card' },
  categories: { 'chase:5678': 'Gifts' },
  statementInterest: { Card: 'Gifts', Elsewhere: 'Gifts' },
};
const payees = new Map([['CAR WASH', 'Sparkle Car Wash']]);

const chase = (card: string, ...rows: string[]) => ({
  name: `Chase${card}_Activity.csv`,
  text: [
    'Transaction Date,Post Date,Description,Category,Type,Amount,Memo',
    ...rows.map((row) => `${row},`),
  ].join('\n'),
});
const carWash = '06/04/2026,06/07/2026,CAR WASH,Automotive,Sale,-2.00';
const grocery = '06/10/2026,06/11/2026,CORNER GROCERY,Groceries,Sale,-30.00';
const present = '06/12/2026,06/13/2026,TOY SHOP,Shopping,Sale,-15.00';

const statuses = ({ accounts }: ImportResult) =>
  accounts.map(({ account, rows }) => [account, ...rows.map((row) => row.status)]);

test('readImport refuses every file when one is unreadable or unmapped', () => {
  const good = chase('1234', carWash);
  assert.throws(() => readImport([], { config, payees }), /No CSV files/);
  assert.throws(
    () => readImport([good, { name: 'odd.csv', text: 'A,B\n1,2\n' }], { config, payees }),
    /Nothing imported; fix or remove these files:\n {2}odd\.csv: /,
  );
  assert.throws(
    () => readImport([good, chase('9999', carWash)], { config, payees }),
    /add these account keys to config\/accounts\.json: chase:9999/,
  );
});

test('readImport leaves out rows outside the dates, and repeats in overlapping files', () => {
  const ready = readImport([chase('1234', carWash, grocery), chase('1234', grocery, present)], {
    config,
    payees,
    since: '2026-06-05',
    until: '2026-06-11',
  });
  assert.deepEqual(
    ready.accounts.map(([account, rows]) => [account, rows.map((p) => p.row.payee)]),
    [['Card', ['CORNER GROCERY']]],
  );
  assert.deepEqual(ready.leftOut, [
    ['before 2026-06-05', 1],
    ['after 2026-06-11', 1],
  ]);
  assert.deepEqual(touchedInterestAccounts(ready), [{ account: 'Card', category: 'Gifts' }]);
});

test('an import does what its plan said, and importing again adds nothing', async () => {
  await withTestBudget(
    { accounts: ['Card', 'Gift Card', 'Elsewhere'], categories: ['Gifts'] },
    async ({ accounts, categories }) => {
      const card = accounts.get('Card') as string;
      await api.addTransactions(card, [
        { date: '2026-06-09', amount: -3000, payee_name: 'Grocer', notes: 'typed in' },
      ]);
      const ready = readImport([chase('1234', carWash, grocery), chase('5678', present)], {
        config,
        payees,
      });
      const all = () => api.getTransactions(card, '2026-01-01', '2026-12-31');

      const plan = await planImport(ready);
      assert.deepEqual(statuses(plan), [
        ['Card', 'new', 'matched'],
        ['Gift Card', 'new'],
      ]);
      assert.deepEqual(plan.accounts[0]?.rows, [
        {
          date: '2026-06-04',
          amount: -200,
          description: 'CAR WASH',
          payee: 'Sparkle Car Wash',
          notes: null,
          status: 'new',
        },
        {
          date: '2026-06-10',
          amount: -3000,
          description: 'CORNER GROCERY',
          payee: 'Corner Grocery',
          notes: null,
          status: 'matched',
          existing: { date: '2026-06-09', payee: 'Grocer', notes: 'typed in' },
        },
      ]);
      assert.equal((await all()).length, 1, 'a plan changes nothing');

      const result = await applyImport(ready);
      assert.deepEqual(result.accounts, plan.accounts);
      assert.equal(result.categorized, 1);
      assert.deepEqual(
        (await all()).map((t) => [t.date, t.amount, t.cleared]),
        [
          ['2026-06-09', -3000, true],
          ['2026-06-04', -200, true],
        ],
      );
      const [gift] = await api.getTransactions(
        accounts.get('Gift Card') as string,
        '2026-01-01',
        '2026-12-31',
      );
      assert.equal(gift?.category, categories.get('Gifts'));

      const again = await applyImport(ready);
      assert.deepEqual(statuses(again), [
        ['Card', 'imported', 'imported'],
        ['Gift Card', 'imported'],
      ]);
      assert.equal(again.categorized, 0);
      assert.equal((await all()).length, 2);

      // Rows stay imported when Actual has something to update on them.
      const [groceries, wash] = await all();
      await api.updateTransaction(groceries?.id as string, { notes: '' });
      await api.updateTransaction(wash?.id as string, { cleared: false });
      assert.deepEqual(statuses(await applyImport(ready))[0], ['Card', 'imported', 'imported']);
      assert.ok((await all()).every((t) => t.cleared));
    },
  );
});
