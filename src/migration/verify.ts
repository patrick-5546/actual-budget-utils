import { styleText } from 'node:util';
import * as api from '@actual-app/api';
import { previousMonth } from '../util/dates.ts';
import { formatCents } from '../util/money.ts';
import { facts, print, table } from '../util/output.ts';
import type { MigrationConfig } from './config.ts';
import type { Dataset } from './dataset.ts';
import { rolloverFromCategories } from './load.ts';
import type { Sources } from './sources.ts';

interface Row {
  id: string;
  account: string;
  date: string;
  amount: number;
  category: string | null;
  transferId: string | null;
}

const add = (map: Map<string, number>, key: string, amount: number) =>
  map.set(key, (map.get(key) ?? 0) + amount);

function compareTotals(
  label: string,
  expected: Map<string, number>,
  actual: Map<string, number>,
  fail: (message: string) => void,
): void {
  for (const key of new Set([...expected.keys(), ...actual.keys()])) {
    const want = expected.get(key) ?? 0;
    const got = actual.get(key) ?? 0;
    if (want !== got) {
      fail(`${label} ${key}: expected ${formatCents(want)}, budget has ${formatCents(got)}`);
    }
  }
}

/**
 * Check the open budget against the dataset it was built from (every account,
 * month, category, transfer and budget amount) and against Firefly, then print
 * each account's balance on the cutoff. Returns whether every check passed.
 */
export async function verifyBudget(
  dataset: Dataset,
  sources: Sources,
  config: MigrationConfig,
): Promise<boolean> {
  let problems = 0;
  const fail = (message: string) => {
    problems += 1;
    if (problems <= 50) {
      console.log(`  ${styleText('red', '✗')} ${message}`);
    }
  };

  const accounts = await api.getAccounts();
  const accountName = new Map(accounts.map((a) => [a.id, a.name]));
  const categoryName = new Map((await api.getCategories()).map((c) => [c.id, c.name]));
  const rows: Row[] = [];
  for (const account of accounts) {
    for (const t of await api.getTransactions(account.id, '1900-01-01', '2100-12-31')) {
      // A split transaction counts as its parts.
      const parts = t.is_parent ? (t.subtransactions ?? []) : t.is_child ? [] : [t];
      for (const part of parts) {
        rows.push({
          id: part.id,
          account: account.name,
          date: t.date,
          amount: part.amount,
          category: part.category ? (categoryName.get(part.category) ?? part.category) : null,
          transferId: part.transfer_id ?? null,
        });
      }
    }
  }

  print('Checking the budget against the migration dataset…');
  const expected = dataset.transactions.flatMap((t) =>
    t.splits ? t.splits.map((part) => ({ ...t, ...part })) : [t],
  );
  if (rows.length !== expected.length) {
    fail(`${expected.length} transactions expected, the budget has ${rows.length}`);
  }
  const want = { months: new Map<string, number>(), categories: new Map<string, number>() };
  const got = { months: new Map<string, number>(), categories: new Map<string, number>() };
  for (const t of expected) {
    add(want.months, `${t.account} ${t.date.slice(0, 7)}`, t.amount);
    add(want.categories, `${t.category ?? '(none)'} ${t.date.slice(0, 7)}`, t.amount);
  }
  for (const t of rows) {
    add(got.months, `${t.account} ${t.date.slice(0, 7)}`, t.amount);
    add(got.categories, `${t.category ?? '(none)'} ${t.date.slice(0, 7)}`, t.amount);
  }
  compareTotals('account month', want.months, got.months, fail);
  compareTotals('category month', want.categories, got.categories, fail);

  const byId = new Map(rows.map((r) => [r.id, r]));
  let transfers = 0;
  for (const t of rows.filter((r) => r.transferId)) {
    const other = byId.get(t.transferId as string);
    transfers += 1;
    if (!other || other.transferId !== t.id || other.amount !== -t.amount) {
      fail(`transfer ${t.date} ${t.account} ${formatCents(t.amount)} has no matching other side`);
    }
  }

  const budgetWant = new Map(dataset.budgets.map((b) => [`${b.category} ${b.month}`, b.amount]));
  const budgetGot = new Map<string, number>();
  for (const month of new Set(dataset.budgets.map((b) => b.month))) {
    const budgetMonth = await api.getBudgetMonth(month);
    for (const group of budgetMonth.categoryGroups) {
      for (const category of group.categories ?? []) {
        const budgeted = Number(category.budgeted ?? 0);
        if (budgeted) {
          budgetGot.set(`${String(category.name)} ${month}`, budgeted);
        }
      }
    }
  }
  compareTotals('budget', budgetWant, budgetGot, fail);

  const budgetType = (await api.getPreferences()).budgetType ?? 'envelope';
  if (budgetType !== dataset.budgetType) {
    fail(
      `the budget uses ${budgetType} budgeting, config/migration.json says ${dataset.budgetType}`,
    );
  }

  // Which categories roll over in a month, against what the config says.
  const months = await api.getBudgetMonths();
  const later = dataset.rolloverFrom ? rolloverFromCategories(dataset) : [];
  const checkRollover = async (month: string | undefined, expected: (name: string) => boolean) => {
    if (!month || !months.includes(month)) {
      return;
    }
    for (const group of (await api.getBudgetMonth(month)).categoryGroups) {
      for (const category of group.categories ?? []) {
        const name = String(category.name);
        if (!group.is_income && (category.carryover === true) !== expected(name)) {
          fail(`${name} ${expected(name) ? "doesn't roll" : 'rolls'} its balance over in ${month}`);
        }
      }
    }
  };
  await checkRollover(
    months.at(-1),
    (name) => dataset.rolloverCategories.includes(name) || later.includes(name),
  );
  if (dataset.rolloverFrom) {
    await checkRollover(previousMonth(dataset.rolloverFrom), (name) =>
      dataset.rolloverCategories.includes(name),
    );
  }

  print('Checking the budget against Firefly…');
  const fireflyTotal = new Map<string, number>();
  for (const r of [...sources.firefly, ...sources.superseded]) {
    add(fireflyTotal, r.account, r.amount);
  }
  const explained = new Map<string, number>();
  for (const r of sources.raw) {
    add(explained, r.account, r.amount);
  }
  for (const r of sources.superseded) {
    add(explained, r.account, -r.amount);
  }
  const balance = new Map<string, number>();
  for (const t of rows.filter((r) => r.date <= config.cutoff)) {
    add(balance, t.account, t.amount);
  }
  for (const [account, firefly] of fireflyTotal) {
    const difference = (balance.get(account) ?? 0) - firefly;
    if (difference !== (explained.get(account) ?? 0)) {
      fail(
        `${account}: differs from Firefly by ${formatCents(difference)}, but the raw files ` +
          `only explain ${formatCents(explained.get(account) ?? 0)}`,
      );
    }
  }

  const fileBalances = new Map(sources.rawChecks.map((c) => [c.account, c.fileBalance]));
  const optional = (cents: number | undefined): string =>
    cents === undefined ? '' : formatCents(cents);
  print(
    `Balances on ${config.cutoff} (compare with your statements)`,
    table(
      [
        { title: 'Account' },
        { title: 'Actual', align: 'right' },
        { title: 'Firefly', align: 'right' },
        { title: 'Bank file', align: 'right' },
      ],
      config.accounts.map((account) => [
        account.name + (accountName.size > 0 && account.closed ? ' (closed)' : ''),
        formatCents(balance.get(account.name) ?? 0),
        optional(fireflyTotal.get(account.name)),
        optional(fileBalances.get(account.name)),
      ]),
    ),
  );

  const onBudget = new Set(config.accounts.filter((a) => !a.offBudget).map((a) => a.name));
  const uncategorized = rows.filter(
    (r) => !r.category && !r.transferId && onBudget.has(r.account),
  ).length;
  print(
    facts([
      ['Transactions', `${rows.length} (${transfers / 2} transfers)`],
      ['Uncategorized', `${uncategorized} on-budget`],
      ['Budget amounts', String(dataset.budgets.length)],
      ['Undecided', `${dataset.undecided.length} review rows`],
      ['Added', dataset.addedCategories.map((name) => `category ${name}`)],
    ]),
    problems === 0
      ? styleText('green', '✓ Every check passed')
      : styleText('red', `✗ ${problems} problem(s)`),
  );
  return problems === 0;
}
