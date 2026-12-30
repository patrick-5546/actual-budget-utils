import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { withBudget } from '../actual/client.ts';
import { loadAccountsConfig } from '../config.ts';
import { csvFilesIn } from '../util/csv.ts';
import { formatCents, parseCents } from '../util/money.ts';
import { countCell, countLines, facts, print, table } from '../util/output.ts';
import {
  applyImport,
  ImportError,
  type ImportedRow,
  type ImportResult,
  planImport,
  type ReadyImport,
  readImport,
  touchedInterestAccounts,
} from '../workflow/import.ts';
import { addInterest, type InterestAccount, interestDue } from '../workflow/interest.ts';
import { unnamedPayees } from '../workflow/payee-guesses.ts';
import { payeeMap } from '../workflow/payees.ts';

/** Read the bank CSV files in `paths`, using config/. */
export function readBankFiles(
  paths: readonly string[],
  options: { since?: string; until?: string },
): ReadyImport {
  for (const [flag, value] of [
    ['--since', options.since],
    ['--until', options.until],
  ] as const) {
    if (value && !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      throw new Error(`${flag} must be a YYYY-MM-DD date, not ${value}`);
    }
  }
  return readImport(
    csvFilesIn(paths).map((path) => ({ name: basename(path), text: readFileSync(path, 'utf8') })),
    {
      config: loadAccountsConfig(),
      payees: payeeMap(),
      since: options.since,
      until: options.until,
    },
  );
}

/** Import bank CSV files into the budget (or, with dryRun, report what would change). */
export async function importFiles(
  paths: string[],
  options: { dryRun?: boolean; since?: string; until?: string },
): Promise<void> {
  const ready = readBankFiles(paths, options);
  await withBudget(async () => {
    print(options.dryRun ? 'Dry run: nothing will change.' : 'Importing…');
    try {
      printResult(ready, await (options.dryRun ? planImport(ready) : applyImport(ready)));
    } catch (error) {
      if (error instanceof ImportError) {
        printResult(ready, error.result);
      }
      throw error;
    }
    for (const interest of touchedInterestAccounts(ready)) {
      const months = await interestDue(interest);
      if (months.length === 0) {
        continue;
      }
      if (options.dryRun || !process.stdin.isTTY) {
        console.log(facts([['Interest due', `${interest.account}: ${months.join(', ')}`]]));
      } else {
        await askForInterest(interest, months);
      }
    }
  });
}

function printResult(ready: ReadyImport, result: ImportResult): void {
  const { venmoNotes, leftOut } = ready;
  const unnamed = unnamedPayees(ready).length;
  const count = (rows: readonly ImportedRow[], status: ImportedRow['status']) =>
    rows.filter((row) => row.status === status).length;
  const all = result.accounts.flatMap(({ rows }) => rows);
  print(
    table(
      [
        { title: 'Account' },
        { title: 'New', align: 'right' },
        { title: 'Matched', align: 'right' },
        { title: 'Already in', align: 'right' },
      ],
      result.accounts.map(({ account, rows }) => [
        account,
        countCell(count(rows, 'new'), 'bold'),
        countCell(count(rows, 'matched')),
        countCell(count(rows, 'imported')),
      ]),
      [
        'Total',
        String(count(all, 'new')),
        String(count(all, 'matched')),
        String(count(all, 'imported')),
      ],
    ),
    facts([
      [
        'Categorized',
        result.categorized > 0 ? `${result.categorized} by config/accounts.json` : [],
      ],
      [
        'Venmo notes',
        venmoNotes
          ? `${venmoNotes.noted} of ${venmoNotes.total} Venmo rows got one from the statements`
          : [],
      ],
      [
        'Payees',
        unnamed > 0
          ? `${unnamed} without a name in config/payees.csv; guess-payees can add them before an import`
          : [],
      ],
      [
        'Check',
        all.flatMap((row) =>
          row.sameAs
            ? [
                `${row.date} ${formatCents(row.amount)} ${row.description}: same date and amount ` +
                  `as ${row.sameAs}, already in the budget`,
              ]
            : [],
        ),
      ],
      ['Left out', countLines(leftOut)],
    ]),
  );
}

/** Ask for each month's interest; a month with none takes 0, so it isn't asked about again. */
async function askForInterest(interest: InterestAccount, months: readonly string[]): Promise<void> {
  print('Enter the interest from each statement:');
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    for (const month of months) {
      let answer: string;
      try {
        answer = (
          await prompt.question(`  ${interest.account} interest for ${month} (blank to skip): `)
        ).trim();
      } catch (error) {
        // Ctrl+D: the rest are asked about next time.
        if ((error as { code?: string }).code === 'ABORT_ERR') {
          break;
        }
        throw error;
      }
      if (answer) {
        const { date, balance } = await addInterest(interest, month, parseCents(answer));
        console.log(`    balance on ${date}: ${formatCents(balance)}, as on the statement?`);
      }
    }
  } finally {
    prompt.close();
  }
}
