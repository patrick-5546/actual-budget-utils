import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as api from '@actual-app/api';
import { withTestBudget } from '../actual/test-budget.ts';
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
  assert.deepEqual(ready.leftOut, []);
  assert.throws(
    () => readImport([chase('1234', carWash)], { config, payees, since: '2026-06-05' }),
    /no rows to import from 2026-06-05/,
  );
  assert.deepEqual(touchedInterestAccounts(ready), [{ account: 'Card', category: 'Gifts' }]);
});

test('readImport says which moves between cash categories it left out', () => {
  const cash = {
    name: 'Individual Cash Account - 2026.csv',
    text:
      'Transaction date,Description,Type,Amount\n' +
      '6/8/2026,Rainy day,Transfer,-10.00\n6/9/2026,Employer,Deposit,50.00\n',
  };
  const accounts = { 'wealthfront:Individual Cash Account': 'Cash' };
  const ready = readImport([cash], { config: { ...config, accounts }, payees });
  assert.equal(ready.accounts[0]?.[1].length, 1);
  assert.deepEqual(ready.leftOut, [
    ['Individual Cash Account - 2026.csv: moves inside one account (wealthfront:Rainy day)', 1],
  ]);
});

test('Venmo notes are counted by the bank rows inside the dates', () => {
  const statement = {
    name: 'VenmoStatement.csv',
    text: [
      'ID,Datetime,Type,Status,Note,From,To,Amount (total),Funding Source',
      '1,2026-06-01T10:00:00,Payment,Complete,rent,Me,Sam,- $20.00,Bank',
      '2,2026-06-09T10:00:00,Payment,Complete,pizza,Me,Kim,- $5.00,Bank',
    ].join('\n'),
  };
  const bank = chase(
    '1234',
    '06/02/2026,06/02/2026,VENMO PAYMENT,,Sale,-20.00',
    '06/11/2026,06/11/2026,VENMO PAYMENT,,Sale,-5.00',
    '06/20/2026,06/20/2026,VENMO PAYMENT,,Sale,-7.00',
  );
  const ready = readImport([bank, statement], { config, payees, since: '2026-06-10' });
  assert.deepEqual(ready.venmoNotes, { noted: 1, total: 2 });
  assert.deepEqual(
    ready.accounts[0]?.[1].map((p) => p.notes),
    ['Venmo to Kim: pizza', null],
  );
  assert.equal(readImport([bank], { config, payees }).venmoNotes, undefined);
});

test('an import does what its plan said, and importing again adds nothing', async () => {
  await withTestBudget(
    { accounts: ['Card', 'Gift Card', 'Elsewhere'], categories: ['Gifts'] },
    async ({ accounts, categories }) => {
      const card = accounts.get('Card') as string;
      await api.addTransactions(card, [
        {
          date: '2026-06-09',
          amount: -3000,
          payee_name: 'Grocer',
          category: categories.get('Gifts'),
          notes: 'typed in',
        },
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
          transfer: false,
          notes: null,
          status: 'new',
        },
        {
          date: '2026-06-10',
          amount: -3000,
          description: 'CORNER GROCERY',
          payee: 'Grocer',
          transfer: false,
          category: 'Gifts',
          notes: null,
          status: 'matched',
          existing: { date: '2026-06-09', notes: 'typed in' },
        },
      ]);
      assert.equal((await all()).length, 1, 'a plan changes nothing');

      const result = await applyImport(ready);
      assert.deepEqual(statuses(result), statuses(plan));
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

test("a plan shows what the budget's rules will do with new rows", async () => {
  await withTestBudget(
    { accounts: ['Card', 'Gift Card', 'Cash'], categories: ['Food', 'Gifts'] },
    async ({ accounts, categories }) => {
      const [card, cash] = ['Card', 'Cash'].map((name) => accounts.get(name) as string);
      const grocer = await api.createPayee({ name: 'Corner Grocery' });
      const cafe = await api.createPayee({ name: 'Cafe' });
      const fromCash = (await api.getPayees()).find((p) => p.transfer_acct === cash)?.id;
      const rule = (field: string, op: string, value: string, set: string, to?: string) =>
        api.createRule({
          stage: null,
          conditionsOp: 'and',
          conditions: [{ field, op, value }],
          actions: [{ op: 'set', field: set, value: to }],
        } as Parameters<typeof api.createRule>[0]);
      await rule('payee', 'is', grocer, 'category', categories.get('Food'));
      await rule('imported_payee', 'contains', 'toy', 'category', categories.get('Food'));
      await rule('imported_payee', 'contains', 'autopay', 'payee', fromCash);
      await rule('imported_payee', 'contains', 'espresso', 'payee', cafe);

      const ready = readImport(
        [
          chase(
            '1234',
            grocery,
            carWash,
            '06/11/2026,06/12/2026,AUTOPAY,,Payment,40.00',
            '06/12/2026,06/12/2026,ESPRESSO BAR,,Sale,-4.00',
          ),
          // The fixed category wins over the rule.
          chase('5678', present),
        ],
        { config: { ...config, statementInterest: {} }, payees },
      );
      const rows = (await planImport(ready)).accounts.flatMap((a) => a.rows);
      assert.deepEqual(
        rows.map((r) => [r.description, r.payee, r.transfer, r.category]),
        [
          ['CORNER GROCERY', 'Corner Grocery', false, 'Food'],
          ['CAR WASH', 'Sparkle Car Wash', false, undefined],
          ['AUTOPAY', 'Cash', true, undefined],
          ['ESPRESSO BAR', 'Cafe', false, undefined],
          ['TOY SHOP', 'Toy Shop', false, 'Gifts'],
        ],
      );

      await applyImport(ready);
      const payee = new Map((await api.getPayees()).map((p) => [p.id, p]));
      const category = new Map((await api.getCategories()).map((c) => [c.id, c.name]));
      const imported = [
        ...(await api.getTransactions(card as string, '2026-01-01', '2026-12-31')),
        ...(await api.getTransactions(
          accounts.get('Gift Card') as string,
          '2026-01-01',
          '2026-12-31',
        )),
      ];
      const again = (await planImport(ready)).accounts.flatMap((a) => a.rows);
      const shown = (all: typeof rows) => all.map((r) => [r.payee, r.transfer, r.category]);
      assert.deepEqual(shown(again), shown(rows), 'rows that are already in show the same');
      for (const row of rows) {
        const t = imported.find((i) => i.imported_payee === row.description);
        const p = payee.get(t?.payee ?? '');
        assert.equal(p?.transfer_acct ? 'Cash' : p?.name, row.payee);
        assert.equal(Boolean(t?.transfer_id), row.transfer);
        assert.equal(category.get(t?.category ?? ''), row.category);
      }
    },
  );
});

test('a plan shows a row that matches a transfer as that transfer', async () => {
  await withTestBudget({ accounts: ['Card', 'Cash'], categories: [] }, async ({ accounts }) => {
    const card = accounts.get('Card') as string;
    const cash = (await api.getPayees()).find((p) => p.transfer_acct === accounts.get('Cash'));
    await api.addTransactions(card, [{ date: '2026-06-10', amount: 4000, payee: cash?.id }], {
      runTransfers: true,
    });
    const ready = readImport([chase('1234', '06/11/2026,06/12/2026,AUTOPAY,,Payment,40.00')], {
      config: { ...config, categories: {}, statementInterest: {} },
      payees,
    });
    const [row] = (await planImport(ready)).accounts[0]?.rows ?? [];
    assert.deepEqual([row?.status, row?.payee, row?.transfer], ['matched', 'Cash', true]);
  });
});

test('a plan points out a new row that the bank may have reworded', async () => {
  await withTestBudget({ accounts: ['Card'], categories: ['Gifts'] }, async ({ accounts }) => {
    const plain = { config: { ...config, statementInterest: {} }, payees };
    await applyImport(readImport([chase('1234', carWash, grocery)], plain));
    const reworded = carWash.replace('CAR WASH', 'CAR WASH PHONE NUMBER');
    const twice = grocery.replace('CORNER GROCERY', 'OTHER SHOP');
    const plan = await planImport(readImport([chase('1234', reworded, grocery, twice)], plain));
    assert.deepEqual(
      plan.accounts[0]?.rows.map((r) => [r.status, r.sameAs]),
      [
        ['new', 'Sparkle Car Wash'],
        ['imported', undefined],
        ['new', undefined],
      ],
      'a purchase that is in the files itself is not a duplicate',
    );

    const again = readImport([chase('1234', reworded)], plain);
    await applyImport(again);
    const card = accounts.get('Card') as string;
    const onDay = () => api.getTransactions(card, '2026-06-04', '2026-06-04');
    const copy = (await onDay()).find((t) => t.imported_payee === 'CAR WASH PHONE NUMBER');
    await api.deleteTransaction(copy?.id as string);
    assert.deepEqual(statuses(await applyImport(again)), [['Card', 'imported']]);
    assert.equal((await onDay()).length, 1, 'a deleted copy does not come back');
  });
});
