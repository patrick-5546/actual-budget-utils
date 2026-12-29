import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import * as api from '@actual-app/api';
import { withBudget } from '../actual/client.ts';
import { type BankId, type BankRow, importedIds, parseBankFile } from '../banks/banks.ts';
import {
  applyVenmoNotes,
  isVenmoStatement,
  parseVenmoStatement,
  type VenmoRow,
  venmoBankNotes,
} from '../banks/venmo.ts';
import { loadAccountsConfig } from '../config.ts';
import { addStatementInterest } from '../interest.ts';
import { csvFilesIn } from '../migration/sources.ts';
import { payeeMap, payeeName } from '../payees.ts';
import { parseCsv } from '../util/csv.ts';
import { type Cell, countCell, countLines, facts, print, table } from '../util/output.ts';

type NewTransaction = Parameters<typeof api.importTransactions>[1][number];

/**
 * Cards first: a payment rule on the card side creates the transfer's other
 * half in the cash account, which the cash account's own file then matches.
 */
const BANK_ORDER: readonly BankId[] = [
  'chase',
  'capitalone',
  'citi',
  'bilt',
  'bmo',
  'paypal',
  'wealthfront',
];

interface Pending {
  bank: BankId;
  row: BankRow;
  importedId: string;
  /** Actual account on the other side of a move the file itself names. */
  transferTo?: string;
  /** From a Venmo statement in the same import. */
  notes: string | null;
  /** The category config/accounts.json gives every row from this account key. */
  category?: string;
}

/** Import bank CSV files into the budget (or, with dryRun, report what would change). */
export async function importFiles(
  paths: string[],
  options: { dryRun?: boolean; since?: string; until?: string; local?: string },
): Promise<void> {
  for (const [flag, value] of [
    ['--since', options.since],
    ['--until', options.until],
  ] as const) {
    if (value && !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      throw new Error(`${flag} must be a YYYY-MM-DD date, not ${value}`);
    }
  }
  const files = csvFilesIn(paths);
  if (files.length === 0) {
    throw new Error('No CSV files to import');
  }
  const { accounts, categories, statementInterest } = loadAccountsConfig();
  const payees = payeeMap();
  const byAccount = new Map<string, Pending[]>();
  const skipped = new Map<string, number>();
  const count = (reason: string, n = 1) => skipped.set(reason, (skipped.get(reason) ?? 0) + n);
  const errors: string[] = [];
  const unknownKeys = new Set<string>();
  const venmoRows: VenmoRow[] = [];

  for (const file of files) {
    let parsed: ReturnType<typeof parseBankFile>;
    try {
      const text = readFileSync(file, 'utf8');
      if (isVenmoStatement(text)) {
        venmoRows.push(...parseVenmoStatement(text));
        continue;
      }
      parsed = parseBankFile(file, parseCsv(text));
    } catch (error) {
      errors.push(`${basename(file)}: ${(error as Error).message}`);
      continue;
    }
    for (const [reason, n] of Object.entries(parsed.skipped)) {
      count(`${parsed.file}: ${reason}`, n);
    }
    const ids = importedIds(parsed.rows);
    parsed.rows.forEach((row, i) => {
      if (options.since && row.date < options.since) {
        count(`before ${options.since}`);
        return;
      }
      if (options.until && row.date > options.until) {
        count(`after ${options.until}`);
        return;
      }
      const account = accounts[row.accountKey];
      if (!account) {
        unknownKeys.add(row.accountKey);
        return;
      }
      let transferTo: string | undefined;
      if (row.transferTo) {
        transferTo = accounts[row.transferTo];
        if (!transferTo) {
          count(`${parsed.file}: moves inside one account (${row.transferTo})`);
          return;
        }
      }
      const pending = byAccount.get(account) ?? [];
      // Overlapping files repeat rows with the same import id; keep one.
      if (!pending.some((p) => p.importedId === ids[i])) {
        pending.push({
          bank: parsed.bank,
          row,
          importedId: ids[i] as string,
          transferTo,
          notes: null,
          category: categories[row.accountKey],
        });
      }
      byAccount.set(account, pending);
    });
  }
  if (errors.length > 0) {
    throw new Error(`Nothing imported; fix or remove these files:\n  ${errors.join('\n  ')}`);
  }
  if (unknownKeys.size > 0) {
    throw new Error(
      `Nothing imported; add these account keys to config/accounts.json: ${[...unknownKeys].join(', ')}`,
    );
  }

  let venmoCopied: string | string[] = [];
  const venmoNotes = venmoBankNotes(venmoRows);
  if (venmoNotes.length > 0) {
    const all = [...byAccount.values()].flat();
    const targets = all.map((p) => ({
      date: p.row.date,
      amount: p.row.amount,
      description: p.row.payee,
      notes: p.notes,
    }));
    const unmatched = applyVenmoNotes(targets, venmoNotes);
    targets.forEach((target, i) => {
      (all[i] as Pending).notes = target.notes;
    });
    venmoCopied = `${venmoNotes.length - unmatched.length} of ${venmoNotes.length} copied onto bank rows`;
  }

  const order = (pending: Pending[]) => Math.min(...pending.map((p) => BANK_ORDER.indexOf(p.bank)));
  const ordered = [...byAccount].sort(([, a], [, b]) => order(a) - order(b));

  const target = options.local
    ? ({ kind: 'local', budgetId: options.local } as const)
    : ({ kind: 'server' } as const);
  await withBudget(target, async () => {
    const accountIds = new Map((await api.getAccounts()).map((a) => [a.name, a.id]));
    const accountId = (name: string): string => {
      const id = accountIds.get(name);
      if (!id) {
        throw new Error(`The budget has no account named ${JSON.stringify(name)}`);
      }
      return id;
    };
    const transferPayees = new Map(
      (await api.getPayees()).flatMap((p) => (p.transfer_acct ? [[p.transfer_acct, p.id]] : [])),
    );
    const categoryIds = new Map((await api.getCategories()).map((c) => [c.name, c.id]));
    for (const name of new Set([
      ...Object.values(categories),
      ...Object.values(statementInterest),
    ])) {
      if (!categoryIds.has(name)) {
        throw new Error(`config/accounts.json names the category ${name}, which the budget lacks`);
      }
    }
    print(options.dryRun ? 'Dry run: nothing will change.' : 'Importing…');
    const totals = { added: 0, matched: 0, unchanged: 0, categorized: 0 };
    const results: Cell[][] = [];
    const showResults = () =>
      print(
        table(
          [
            { title: 'Account' },
            { title: 'New', align: 'right' },
            { title: 'Matched', align: 'right' },
            { title: 'Already in', align: 'right' },
          ],
          results,
          ['Total', String(totals.added), String(totals.matched), String(totals.unchanged)],
        ),
        facts([
          [
            'Categorized',
            totals.categorized > 0 ? `${totals.categorized} by config/accounts.json` : [],
          ],
          ['Venmo notes', venmoCopied],
          ['Left out', countLines(skipped)],
        ]),
      );
    for (const [account, pending] of ordered) {
      const id = accountId(account);
      const transactions: NewTransaction[] = pending.map(
        ({ row, importedId, transferTo, notes }) => ({
          account: id,
          date: row.date,
          amount: row.amount,
          imported_payee: row.payee,
          imported_id: importedId,
          cleared: true,
          ...(notes ? { notes } : {}),
          ...(transferTo
            ? { payee: transferPayees.get(accountId(transferTo)) ?? null }
            : { payee_name: payeeName(row.payee, payees) }),
        }),
      );
      const result = await api.importTransactions(id, transactions, {
        dryRun: Boolean(options.dryRun),
        reimportDeleted: false,
        payeeNameNormalization: 'original',
      });
      if (result.errors?.length) {
        showResults();
        throw new Error(`${account}: ${JSON.stringify(result.errors)}`);
      }
      let categorized = 0;
      if (!options.dryRun) {
        // A matched row is in the bank's file, so it has cleared.
        for (const updated of result.updated) {
          await api.updateTransaction(updated, { cleared: true });
        }
        // After the import, because its rules may set another category.
        const fixed = new Map(
          pending.flatMap((p) => (p.category ? [[p.importedId, p.category] as const] : [])),
        );
        const added = new Set(result.added);
        const dates = pending
          .filter((p) => p.category)
          .map((p) => p.row.date)
          .sort();
        if (fixed.size > 0 && added.size > 0) {
          for (const t of await api.getTransactions(
            id,
            dates[0] as string,
            dates.at(-1) as string,
          )) {
            const category = t.imported_id ? fixed.get(t.imported_id) : undefined;
            if (category && added.has(t.id) && !t.transfer_id) {
              await api.updateTransaction(t.id, { category: categoryIds.get(category) });
              categorized += 1;
            }
          }
        }
      }
      const unchanged = pending.length - result.added.length - result.updated.length;
      results.push([
        account,
        countCell(result.added.length, 'bold'),
        countCell(result.updated.length),
        countCell(unchanged),
      ]);
      totals.added += result.added.length;
      totals.matched += result.updated.length;
      totals.unchanged += unchanged;
      totals.categorized += categorized;
    }
    showResults();

    // Accounts this import touches, including the other side of transfers.
    const touched = new Set(
      ordered.flatMap(([account, pending]) => [
        account,
        ...pending.flatMap((p) => (p.transferTo ? [p.transferTo] : [])),
      ]),
    );
    for (const [account, category] of Object.entries(statementInterest)) {
      if (touched.has(account)) {
        await addStatementInterest(
          { id: accountId(account), name: account },
          categoryIds.get(category) as string,
          { dryRun: Boolean(options.dryRun) },
        );
      }
    }
  });
}
