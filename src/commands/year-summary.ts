import { withBudget } from '../actual/client.ts';
import { formatCents } from '../util/money.ts';
import { type Cell, type Column, facts, print, styled, table } from '../util/output.ts';
import {
  lastSummaryMonth,
  type Summary,
  type Totals,
  yearSummary,
} from '../workflow/year-summary.ts';

function printSummary(title: string, { groups, total, income, invested }: Summary): void {
  const amount = (name: string): Column => ({ title: name, align: 'right' });
  const row = ({ name, budgeted, spent, difference = 0 }: Totals): Cell[] => [
    name,
    budgeted === 0 ? '' : formatCents(budgeted),
    formatCents(spent),
    budgeted === 0
      ? ''
      : difference < 0
        ? styled(formatCents(difference), 'red')
        : formatCents(difference),
  ];
  const saved = income - total.spent;
  const left = total.difference;
  const lines: [string, number, string?][] = [
    ['Income', income],
    ['Spent', total.spent],
    ['Saved', saved],
    ['  Invested', invested],
    ['  Left over', saved - invested],
  ];
  if (left !== undefined) {
    lines.push(['Budget', Math.abs(left), left < 0 ? 'over' : 'under']);
  }
  const width = Math.max(...lines.map(([, cents]) => formatCents(cents).length));
  print(
    title,
    table(
      [{ title: 'Category' }, amount('Budgeted'), amount('Spent'), amount('+/-')],
      groups.flatMap((group) => [
        row(group),
        ...group.categories.map((c) => row({ ...c, name: `  ${c.name}` })),
      ]),
      row(total).slice(0, 3),
    ),
    facts(
      lines.map(([label, cents, note = '']) => [
        label,
        `${formatCents(cents).padStart(width)} ${note}`.trimEnd(),
      ]),
    ),
  );
}

/**
 * Print a calendar year, or the part of it so far, laid out like Actual's
 * budget page: what each group and category budgeted and spent, then what was
 * saved.
 */
export async function printYearSummary(year: string, options: { through?: string }): Promise<void> {
  if (!/^\d{4}$/.test(year)) {
    throw new Error(`Year must look like 2026, not ${year}`);
  }
  const last = lastSummaryMonth(year, options.through);
  const summary = await withBudget(() => yearSummary(year, last));
  printSummary(`${year} (${summary.months[0]} to ${summary.months.at(-1)})`, summary);
}
