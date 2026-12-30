import * as api from '@actual-app/api';
import { previousMonth } from '../util/dates.ts';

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

/** A year's summary up to the month `last`, and the months it covers. Needs an open budget. */
export async function yearSummary(
  year: string,
  last: string,
): Promise<Summary & { months: string[] }> {
  const months = (await api.getBudgetMonths()).filter((m) => m.startsWith(`${year}-`) && m <= last);
  if (months.length === 0) {
    throw new Error(`The budget has no months from ${year}-01 to ${last}`);
  }
  const groups: MonthGroup[][] = [];
  for (const month of months) {
    const { categoryGroups } = await api.getBudgetMonth(month);
    groups.push(categoryGroups as unknown as MonthGroup[]);
  }
  return { months, ...summarize(groups) };
}
