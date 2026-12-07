import assert from 'node:assert/strict';
import { test } from 'node:test';
import { payeeReview, transferCheck } from './checks.ts';
import type { DatasetTransaction } from './dataset.ts';
import type { SourceRow } from './pairing.ts';

const row = (id: string, account: string, date: string, amount: number): SourceRow => ({
  id,
  source: 'firefly',
  account,
  date,
  amount,
  description: id,
  notes: null,
  fireflyCategory: 'Transfers',
  importedId: null,
});

test('transferCheck reports unpaired same-amount moves in other accounts only', () => {
  const pair = {
    out: row('out', 'Cash', '2026-01-03', -5000),
    in: row('in', 'Card', '2026-01-03', 5000),
  };
  const transfers = [
    pair.out,
    pair.in,
    row('same-accounts', 'Card', '2026-01-04', 5000),
    row('other-in', 'Checking', '2026-01-05', 5000),
    row('other-pair', 'Card 3', '2026-01-04', 5000),
    row('card-out', 'Card 2', '2026-01-05', -5000),
    row('late', 'Checking', '2026-02-20', 5000),
  ];
  const paired = new Set(['out', 'in', 'other-pair']);
  const cash = (account: string) => account === 'Cash' || account === 'Checking';
  assert.equal(
    transferCheck(pair, transfers, paired, cash, 7),
    'could pair with unpaired 2026-01-05 Checking "other-in"',
  );
});

const tx = (payee: string, importedPayee: string, category: string | null): DatasetTransaction => ({
  id: `${importedPayee}-${Math.random()}`,
  sourceId: '',
  account: 'Card',
  date: '2026-01-01',
  amount: -100,
  payee,
  transferAccount: null,
  transferId: null,
  category,
  importedPayee,
  notes: null,
  importedId: null,
});

test('payeeReview notes keys whose name keeps them from the right rule', () => {
  const transactions = [
    ...Array.from({ length: 3 }, () => tx('Costco', 'COSTCO GAS #1', 'Transportation')),
    tx('Costco', 'COSTCO WHSE #2', 'Groceries'),
    tx('Costco', 'COSTCO WHSE #3', 'Gifts'),
    ...Array.from({ length: 9 }, () => tx('Shop', 'SHOP A', 'Shopping')),
    ...Array.from({ length: 2 }, () => tx('Shop', 'SHOP B', 'Gifts')),
    tx('15800', '15800 NE MAIN ST', 'Relocation'),
    { ...tx('', 'AUTOPAY', null), payee: null, transferAccount: 'Cash' },
  ];
  const review = payeeReview(transactions, new Set(['Card']));
  assert.deepEqual(review.get('COSTCO GAS'), {
    count: 3,
    rule: '',
    check: 'with its own name it gets a rule: Transportation (3 of 3)',
  });
  assert.equal(review.get('COSTCO WHSE')?.check, '');
  assert.deepEqual(review.get('SHOP B'), {
    count: 2,
    rule: 'Shopping',
    check:
      'the Shop rule files these as Shopping, but 2 of 2 are Gifts: give this key its own name',
  });
  assert.equal(review.get('SHOP A')?.check, '');
  assert.equal(review.get('15800')?.check, 'the name has no letters');
  assert.equal(review.has('AUTOPAY'), false);
});
