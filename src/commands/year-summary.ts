import * as api from '@actual-app/api';
import { type Target, withBudget } from '../actual/client.ts';
import { previousMonth } from '../util/dates.ts';
import { formatCents } from '../util/money.ts';
import { type Cell, type Column, facts, print, styled, table } from '../util/output.ts';

/**
 * The last month a year's summary covers: number `through` if given, otherwise
 * the last one that has ended, so a year in progress isn't compared with budgets
 * for months still to come.
 */
export function lastSummaryMonth(year: string, through?: string, now = new Date()): string {
  if (through !== undefined) {
    if (!/^(0?[1-9]|1[0-2])$/.test(through)) {
      throw new Error(`--through must be a month from 1 to 12, not ${through}`);
    }
    return `${year}-${through.padStart(2, '0')}`;
  }
  const ended = previousMonth(
    `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`,
  );
  if (ended < `${year}-01`) {
    throw new Error(`No month of ${year} has ended yet; choose the last one with --through`);
  }
  return ended < `${year}-12` ? ended : `${year}-12`;
}

/** Money put in this category group is saved, not spent. */
const INVESTED_GROUP = 'Savings & Investing';

/** The parts used here of a month's groups, as `api.getBudgetMonth` returns them. */
export interface MonthGroup {
  name: string;
  is_income: boolean;
  hidden: boolean;
  categories: {
    name: string;
    hidden: boolean;
    budgeted?: number;
    spent?: number;
    received?: number;
  }[];
}

export interface Totals {
  name: string;
  budgeted: number;
  spent: number;
  /** Budgeted minus spent, only counting categories with a budget; undefined without any. */
  difference?: number;
}

export interface Summary {
  groups: (Totals & { categories: Totals[] })[];
  total: Totals;
  income: number;
  invested: number;
}

function addUp(name: string, parts: readonly Totals[]): Totals {
  const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
  const differences = parts.flatMap((p) => p.difference ?? []);
  return {
    name,
    budgeted: sum(parts.map((p) => p.budgeted)),
    spent: sum(parts.map((p) => p.spent)),
    difference: differences.length > 0 ? sum(differences) : undefined,
  };
}

/**
 * Add up months of the budget in Actual's order, leaving out hidden groups and
 * categories as its tracking budget does.
 */
export function summarize(months: readonly (readonly MonthGroup[])[]): Summary {
  const groups = new Map<string, Map<string, Totals>>();
  let income = 0;
  let invested = 0;
  for (const group of months.flat()) {
    for (const category of group.categories) {
      const spent = -(category.spent ?? 0);
      if (group.is_income) {
        income += category.hidden ? 0 : (category.received ?? 0);
      } else if (group.name === INVESTED_GROUP) {
        invested += spent;
      } else if (!group.hidden && !category.hidden) {
        const categories = groups.get(group.name) ?? new Map<string, Totals>();
        groups.set(group.name, categories);
        const entry = categories.get(category.name) ?? {
          name: category.name,
          budgeted: 0,
          spent: 0,
        };
        entry.budgeted += category.budgeted ?? 0;
        entry.spent += spent;
        entry.difference = entry.budgeted === 0 ? undefined : entry.budgeted - entry.spent;
        categories.set(category.name, entry);
      }
    }
  }
  const summed = [...groups].map(([name, categories]) => ({
    ...addUp(name, [...categories.values()]),
    categories: [...categories.values()],
  }));
  return { groups: summed, total: addUp('Total', summed), income, invested };
}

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
 * A calendar year, or the part of it so far, laid out like Actual's budget
 * page: what each group and category budgeted and spent, then what was saved.
 */
export async function yearSummary(
  year: string,
  options: { through?: string; local?: string },
): Promise<void> {
  if (!/^\d{4}$/.test(year)) {
    throw new Error(`Year must look like 2026, not ${year}`);
  }
  const last = lastSummaryMonth(year, options.through);
  const target: Target = options.local
    ? { kind: 'local', budgetId: options.local }
    : { kind: 'server' };
  await withBudget(target, async () => {
    const months = (await api.getBudgetMonths()).filter(
      (m) => m.startsWith(`${year}-`) && m <= last,
    );
    if (months.length === 0) {
      throw new Error(`The budget has no months from ${year}-01 to ${last}`);
    }
    const groups: MonthGroup[][] = [];
    for (const month of months) {
      const { categoryGroups } = await api.getBudgetMonth(month);
      groups.push(categoryGroups as unknown as MonthGroup[]);
    }
    printSummary(`${year} (${months[0]} to ${months.at(-1)})`, summarize(groups));
  });
}
