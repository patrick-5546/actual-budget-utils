import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as api from '@actual-app/api';
import { withTestBudget } from '../actual/test-budget.ts';
import { addInterest, interestDue, monthsWithoutInterest } from './interest.ts';

test('finished months without interest, across a year end', () => {
  assert.deepEqual(monthsWithoutInterest('2026-10', '2027-02', new Set(['2026-10', '2026-12'])), [
    '2026-11',
    '2027-01',
  ]);
  assert.deepEqual(monthsWithoutInterest('2026-12', '2026-12', new Set()), []);
});

test('interest is due until a month has some, even 0', async () => {
  await withTestBudget({ accounts: ['Savings'], categories: ['Income'] }, async ({ accounts }) => {
    const interest = { account: 'Savings', category: 'Income' };
    const now = new Date(2026, 7, 15);
    assert.deepEqual(await interestDue(interest, now), [], 'none before the first transaction');

    await api.addTransactions(accounts.get('Savings') as string, [
      { date: '2026-05-20', amount: 10_000 },
    ]);
    assert.deepEqual(await interestDue(interest, now), ['2026-05', '2026-06', '2026-07']);

    assert.deepEqual(await addInterest(interest, '2026-05', 0), {
      date: '2026-05-31',
      balance: 10_000,
    });
    assert.deepEqual(await addInterest(interest, '2026-06', 123), {
      date: '2026-06-30',
      balance: 10_123,
    });
    assert.deepEqual(await interestDue(interest, now), ['2026-07']);
    await assert.rejects(interestDue({ account: 'Other', category: 'Income' }, now), /no account/);
  });
});
