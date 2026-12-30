import assert from 'node:assert/strict';
import { test } from 'node:test';
import { feePurchase, refundPurchase } from './purchases.ts';

const row = (id: string, date: string, amount: number, importedPayee = 'SHOP VANCOUVER BC') => ({
  id,
  account: 'Card',
  date,
  amount,
  payee: 'Shop',
  importedPayee,
});

test('a foreign transaction fee belongs to the purchase it is 3% of', () => {
  const fee = row('fee', '2025-12-18', -229, 'FOREIGN TRANSACTION FEE');
  const rows = [
    row('earlier', '2025-12-10', -7664),
    row('other amount', '2025-12-18', -5000),
    { ...row('other card', '2025-12-18', -7664), account: 'Other Card' },
    row('parking', '2025-12-17', -7664),
    fee,
  ];
  assert.equal(feePurchase(fee, rows)?.id, 'parking');
});

test('a refunded fee belongs to the refund', () => {
  const fee = row('fee', '2025-12-31', 31, 'FOREIGN TRANSACTION FEE');
  const rows = [row('purchase', '2025-12-30', -1066), row('refund', '2025-12-31', 1066), fee];
  assert.equal(feePurchase(fee, rows)?.id, 'refund');
});

test('a refund belongs to the latest same-amount purchase from its payee', () => {
  const refund = row('refund', '2026-10-20', 11261);
  const rows = [
    row('too old', '2026-06-01', -11261),
    row('purchase', '2026-09-12', -11261),
    { ...row('other payee', '2026-09-13', -11261), payee: 'Olaplex' },
    { ...row('other card', '2026-09-14', -11261), account: 'Other Card' },
    row('other amount', '2026-09-15', -6083),
    refund,
  ];
  assert.equal(refundPurchase(refund, rows)?.id, 'purchase');
  assert.equal(refundPurchase(row('charge', '2026-10-20', -11261), rows), undefined);
});
