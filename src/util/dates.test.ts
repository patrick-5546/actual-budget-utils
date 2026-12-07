import assert from 'node:assert/strict';
import { test } from 'node:test';
import { monthEnd, nextMonth, parseDate, previousMonth } from './dates.ts';

test('parseDate reads both export formats', () => {
  assert.equal(parseDate('2026-09-30', 'Y-m-d'), '2026-09-30');
  assert.equal(parseDate('9/3/2026', 'n/j/Y'), '2026-09-03');
  assert.equal(parseDate(' 12/31/2025 ', 'n/j/Y'), '2025-12-31');
});

test('parseDate refuses a changed format or an impossible date', () => {
  assert.throws(() => parseDate('9/3/2026', 'Y-m-d'), /doesn't match/);
  assert.throws(() => parseDate('2026-09-30', 'n/j/Y'), /doesn't match/);
  assert.throws(() => parseDate('2/30/2026', 'n/j/Y'), /calendar date/);
});

test('month arithmetic crosses year ends', () => {
  assert.equal(previousMonth('2026-10'), '2026-09');
  assert.equal(previousMonth('2026-01'), '2025-12');
  assert.equal(nextMonth('2026-12'), '2027-01');
  assert.equal(monthEnd('2028-02'), '2028-02-29');
  assert.equal(monthEnd('2026-12'), '2026-12-31');
});
