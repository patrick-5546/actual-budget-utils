import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pairTransfers, type SourceRow } from './pairing.ts';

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

const cash = (account: string) => account === 'Cash';

test('pairs a card payment from cash with the nearest matching deposit', () => {
  const rows = [
    row('out', 'Cash', '2026-01-10', -5000),
    row('far', 'Card', '2026-01-16', 5000),
    row('near', 'Card', '2026-01-11', 5000),
  ];
  const { pairs, unpaired } = pairTransfers(rows, cash, 7);
  assert.deepEqual(
    pairs.map((p) => [p.out.id, p.in.id]),
    [['out', 'near']],
  );
  assert.deepEqual(
    unpaired.map((r) => r.id),
    ['far'],
  );
});

test('never pairs money leaving a card, within one account, or outside the window', () => {
  const rows = [
    row('card-purchase', 'Card', '2026-02-01', -4000),
    row('reimbursement', 'Cash', '2026-02-02', 4000),
    row('refund-out', 'Cash', '2026-03-01', -100),
    row('refund-in', 'Cash', '2026-03-01', 100),
    row('late-out', 'Cash', '2026-04-01', -700),
    row('late-in', 'Card', '2026-04-20', 700),
  ];
  const { pairs, unpaired } = pairTransfers(rows, cash, 7);
  assert.equal(pairs.length, 0);
  assert.equal(unpaired.length, rows.length);
});
