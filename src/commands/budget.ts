import * as api from '@actual-app/api';
import { type Target, withBudget } from '../actual/client.ts';
import { formatCents } from '../util/money.ts';
import { type Cell, type Column, print, styled, table } from '../util/output.ts';

/**
 * For one calendar year: each expense category's budgeted and spent totals and
 * the difference (positive = under budget), plus the overall total. The
 * yearly scorecard that sum-budget-diffs gave in Firefly.
 */
export async function yearSummary(year: string, options: { local?: string }): Promise<void> {
  if (!/^\d{4}$/.test(year)) {
    throw new Error(`Year must look like 2026, not ${year}`);
  }
  const target: Target = options.local
    ? { kind: 'local', budgetId: options.local }
    : { kind: 'server' };
  await withBudget(target, async () => {
    const months = (await api.getBudgetMonths()).filter((m) => m.startsWith(`${year}-`));
    if (months.length === 0) {
      throw new Error(`The budget has no months in ${year}`);
    }
    const totals = new Map<string, { budgeted: number; spent: number }>();
    for (const month of months) {
      const budgetMonth = await api.getBudgetMonth(month);
      for (const group of budgetMonth.categoryGroups) {
        if (group.is_income) {
          continue;
        }
        for (const category of group.categories ?? []) {
          const name = String(category.name);
          const entry = totals.get(name) ?? { budgeted: 0, spent: 0 };
          entry.budgeted += Number(category.budgeted ?? 0);
          entry.spent += Number(category.spent ?? 0);
          totals.set(name, entry);
        }
      }
    }
    const amount = (title: string): Column => ({ title, align: 'right' });
    const difference = (cents: number): Cell =>
      cents < 0 ? styled(formatCents(cents), 'red') : formatCents(cents);
    let budgeted = 0;
    let spent = 0;
    let unbudgetedSpent = 0;
    const rows: Cell[][] = [];
    const unbudgeted: Cell[][] = [];
    for (const [name, entry] of totals) {
      if (entry.budgeted === 0) {
        if (entry.spent !== 0) {
          unbudgeted.push([name, formatCents(-entry.spent)]);
          unbudgetedSpent += entry.spent;
        }
        continue;
      }
      budgeted += entry.budgeted;
      spent += entry.spent;
      rows.push([
        name,
        formatCents(entry.budgeted),
        formatCents(-entry.spent),
        difference(entry.budgeted + entry.spent),
      ]);
    }
    print(
      `${year} (${months[0]} to ${months.at(-1)})`,
      table([{ title: 'Category' }, amount('Budgeted'), amount('Spent'), amount('+/-')], rows, [
        'Total',
        formatCents(budgeted),
        formatCents(-spent),
        difference(budgeted + spent),
      ]),
      unbudgeted.length > 0
        ? table([{ title: 'Without a budget' }, amount('Spent')], unbudgeted, [
            'Total',
            formatCents(-unbudgetedSpent),
          ])
        : '',
    );
  });
}
