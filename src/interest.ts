import { createInterface } from 'node:readline/promises';
import * as api from '@actual-app/api';
import { monthEnd, nextMonth } from './util/dates.ts';
import { formatCents, parseCents } from './util/money.ts';
import { facts, print } from './util/output.ts';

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

/**
 * Some accounts' interest, e.g. PayPal Savings', shows on the monthly
 * statement and in no download. Ask for each finished month that has none
 * yet and add it on the month's last day; in a dry run, or without a
 * terminal to ask in, list those months instead. A month with no interest
 * takes 0, so it isn't asked about again.
 */
export async function addStatementInterest(
  account: { id: string; name: string },
  categoryId: string,
  options: { dryRun: boolean },
): Promise<void> {
  const rows = await api.getTransactions(account.id, '1900-01-01', '2100-12-31');
  const first = rows.map((t) => t.date).sort()[0];
  if (!first) {
    return;
  }
  const recorded = new Set(
    rows.filter((t) => t.category === categoryId && t.amount >= 0).map((t) => t.date.slice(0, 7)),
  );
  const now = new Date();
  const current = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const missing = monthsWithoutInterest(first.slice(0, 7), current, recorded);
  if (missing.length === 0) {
    return;
  }
  if (options.dryRun || !process.stdin.isTTY) {
    console.log(facts([['Interest due', `${account.name}: ${missing.join(', ')}`]]));
    return;
  }
  print('Enter the interest from each statement:');
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    for (const month of missing) {
      let answer: string;
      try {
        answer = (
          await prompt.question(`  ${account.name} interest for ${month} (blank to skip): `)
        ).trim();
      } catch (error) {
        // Ctrl+D: the rest are asked about next time.
        if ((error as { code?: string }).code === 'ABORT_ERR') {
          break;
        }
        throw error;
      }
      if (!answer) {
        continue;
      }
      const date = monthEnd(month);
      await api.addTransactions(
        account.id,
        [
          {
            date,
            amount: parseCents(answer),
            payee_name: 'Interest',
            category: categoryId,
            imported_payee: 'Interest payment',
            notes: `From the ${month} statement`,
            cleared: true,
          },
        ],
        { learnCategories: false, runTransfers: false },
      );
      const balance = (await api.getTransactions(account.id, '1900-01-01', date)).reduce(
        (sum, t) => sum + t.amount,
        0,
      );
      console.log(`    balance on ${date}: ${formatCents(balance)}, as on the statement?`);
    }
  } finally {
    prompt.close();
  }
}
