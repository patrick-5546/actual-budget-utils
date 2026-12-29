import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lastSummaryMonth } from './year-summary.ts';

test('a year summary stops at the last month that has ended', () => {
  const on = (year: number, month: number, day: number) => new Date(year, month - 1, day);
  assert.equal(lastSummaryMonth('2026', undefined, on(2026, 12, 31)), '2026-11');
  assert.equal(lastSummaryMonth('2026', undefined, on(2027, 1, 1)), '2026-12');
  assert.equal(lastSummaryMonth('2026', undefined, on(2028, 6, 15)), '2026-12');
  assert.throws(() => lastSummaryMonth('2027', undefined, on(2027, 1, 31)), /No month of 2027/);
});

test('--through picks the last month by its number', () => {
  assert.equal(lastSummaryMonth('2026', '6'), '2026-06');
  assert.equal(lastSummaryMonth('2026', '06'), '2026-06');
  assert.equal(lastSummaryMonth('2026', '12'), '2026-12');
  for (const wrong of ['0', '13', '2026-06', 'June']) {
    assert.throws(() => lastSummaryMonth('2026', wrong), /from 1 to 12/);
  }
});
