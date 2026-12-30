import * as api from '@actual-app/api';
import { monthEnd, monthOf, nextMonth } from '../util/dates.ts';

/** The months from `first` up to, not including, `current` that have no interest recorded. */
export function monthsWithoutInterest(
  first: string,
  current: string,
  recorded: ReadonlySet<string>,
): string[] {
  const months: string[] = [];
  for (let month = first; month < current; month = nextMonth(month)) {
    if (!recorded.has(month)) {
      months.push(month);
    }
  }
  return months;
}

/** An account whose interest shows only on its statements, and the category for it. */
export interface InterestAccount {
  account: string;
  category: string;
}

async function findIds({ account, category }: InterestAccount) {
  const accountId = (await api.getAccounts()).find((a) => a.name === account)?.id;
  const categoryId = (await api.getCategories()).find((c) => c.name === category)?.id;
  if (!accountId || !categoryId) {
    throw new Error(`The budget has no account named ${account} or no category named ${category}`);
  }
  return { accountId, categoryId };
}

/**
 * The finished months, since the account's first transaction, that have no
 * interest yet. A month recorded as 0 has none due. Needs an open budget.
 */
export async function interestDue(interest: InterestAccount, now = new Date()): Promise<string[]> {
  const { accountId, categoryId } = await findIds(interest);
  const rows = await api.getTransactions(accountId, '1900-01-01', '2100-12-31');
  const first = rows.map((t) => t.date).sort()[0];
  if (!first) {
    return [];
  }
  const recorded = new Set(
    rows.filter((t) => t.category === categoryId && t.amount >= 0).map((t) => monthOf(t.date)),
  );
  const current = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  return monthsWithoutInterest(monthOf(first), current, recorded);
}

/**
 * Add a month's interest, in cents, on its last day, and return the account's
 * balance that day to compare with the statement. Needs an open budget.
 */
export async function addInterest(
  interest: InterestAccount,
  month: string,
  amount: number,
): Promise<{ date: string; balance: number }> {
  const { accountId, categoryId } = await findIds(interest);
  const date = monthEnd(month);
  await api.addTransactions(
    accountId,
    [
      {
        date,
        amount,
        payee_name: 'Interest',
        category: categoryId,
        imported_payee: 'Interest payment',
        notes: `From the ${month} statement`,
        cleared: true,
      },
    ],
    { learnCategories: false, runTransfers: false },
  );
  const rows = await api.getTransactions(accountId, '1900-01-01', date);
  return { date, balance: rows.reduce((sum, t) => sum + t.amount, 0) };
}
