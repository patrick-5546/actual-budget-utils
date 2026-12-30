import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lastSummaryMonth, type MonthGroup, summarize } from './year-summary.ts';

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

test('summarize adds up visible groups, and keeps income and investing apart', () => {
  const group = (name: string, categories: MonthGroup['categories'], more = {}): MonthGroup => ({
    name,
    is_income: false,
    hidden: false,
    categories,
    ...more,
  });
  const month: MonthGroup[] = [
    group('Essentials', [
      { name: 'Groceries', hidden: false, budgeted: 300, spent: -400 },
      { name: 'Health', hidden: false, budgeted: 0, spent: -50 },
      { name: 'Old', hidden: true, budgeted: 10, spent: -10 },
    ]),
    group('One-off', [{ name: 'Taxes', hidden: false, budgeted: 0, spent: 20 }]),
    group('Savings & Investing', [{ name: 'Investing', hidden: false, spent: -500 }], {
      hidden: true,
    }),
    group('Pass-through', [{ name: 'Reimbursable', hidden: false, spent: -70 }], { hidden: true }),
    group('Income', [{ name: 'Salary', hidden: false, received: 2000 }], { is_income: true }),
  ];
  const { groups, total, income, invested } = summarize([month, month]);
  assert.deepEqual(
    groups.map((g) => [g.name, g.budgeted, g.spent, g.difference]),
    [
      ['Essentials', 600, 900, -200],
      ['One-off', 0, -40, undefined],
    ],
  );
  assert.deepEqual(
    groups[0]?.categories.map((c) => [c.name, c.budgeted, c.spent, c.difference]),
    [
      ['Groceries', 600, 800, -200],
      ['Health', 0, 100, undefined],
    ],
  );
  assert.deepEqual([total.budgeted, total.spent, total.difference], [600, 860, -200]);
  assert.deepEqual([income, invested], [4000, 1000]);
  assert.deepEqual(summarize([month.map((g) => ({ ...g, hidden: false }))]).invested, 500);
});
