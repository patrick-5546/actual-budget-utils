import * as api from '@actual-app/api';
import { runRules } from '../actual/rules.ts';
import { type BankId, type BankRow, importedIds, parseBankFile } from '../banks/banks.ts';
import {
  applyVenmoNotes,
  isVenmoStatement,
  parseVenmoStatement,
  type VenmoRow,
  venmoBankNotes,
} from '../banks/venmo.ts';
import type { AccountsConfig } from '../config.ts';
import { parseCsv } from '../util/csv.ts';
import type { InterestAccount } from './interest.ts';
import { payeeName } from './payees.ts';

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

/** A downloaded file. The name matters: Chase's has the card's last four digits. */
export interface CsvFile {
  name: string;
  text: string;
}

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

/** Parsed files, ready to be planned or applied. */
export interface ReadyImport {
  /** Each account's rows, in the order to import them. */
  accounts: [account: string, rows: Pending[]][];
  config: AccountsConfig;
  payees: ReadonlyMap<string, string>;
  /** Rows left out that may need a look, by reason. */
  leftOut: [reason: string, count: number][];
  /** How many of the bank's Venmo rows got a note, if there was a Venmo statement. */
  venmoNotes?: { noted: number; total: number };
}

/** Parse bank files, refusing all of them if any can't be read or mapped to an account. */
export function readImport(
  files: readonly CsvFile[],
  options: {
    config: AccountsConfig;
    payees: ReadonlyMap<string, string>;
    since?: string;
    until?: string;
  },
): ReadyImport {
  if (files.length === 0) {
    throw new Error('No CSV files to import');
  }
  const { config, payees, since, until } = options;
  const { accounts, categories } = config;
  const byAccount = new Map<string, Pending[]>();
  const leftOut = new Map<string, number>();
  const count = (reason: string, n = 1) => leftOut.set(reason, (leftOut.get(reason) ?? 0) + n);
  const errors: string[] = [];
  const unknownKeys = new Set<string>();
  const venmoRows: VenmoRow[] = [];

  for (const file of files) {
    let parsed: ReturnType<typeof parseBankFile>;
    try {
      if (isVenmoStatement(file.text)) {
        venmoRows.push(...parseVenmoStatement(file.text));
        continue;
      }
      parsed = parseBankFile(file.name, parseCsv(file.text));
    } catch (error) {
      errors.push(`${file.name}: ${(error as Error).message}`);
      continue;
    }
    for (const [reason, n] of Object.entries(parsed.skipped)) {
      count(`${parsed.file}: ${reason}`, n);
    }
    const ids = importedIds(parsed.rows);
    parsed.rows.forEach((row, i) => {
      if ((since && row.date < since) || (until && row.date > until)) {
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
  if (byAccount.size === 0) {
    const dates = [since && `from ${since}`, until && `through ${until}`].filter(Boolean);
    throw new Error(['The files have no rows to import', ...dates].join(' '));
  }

  const order = (pending: Pending[]) => Math.min(...pending.map((p) => BANK_ORDER.indexOf(p.bank)));
  return {
    venmoNotes: copyVenmoNotes([...byAccount.values()].flat(), venmoRows),
    accounts: [...byAccount].sort(([, a], [, b]) => order(a) - order(b)),
    config,
    payees,
    leftOut: [...leftOut],
  };
}

function copyVenmoNotes(
  pending: readonly Pending[],
  venmoRows: VenmoRow[],
): ReadyImport['venmoNotes'] {
  if (venmoRows.length === 0) {
    return undefined;
  }
  const targets = pending.map((p) => ({
    date: p.row.date,
    amount: p.row.amount,
    description: p.row.payee,
    notes: p.notes,
  }));
  const counts = applyVenmoNotes(targets, venmoBankNotes(venmoRows));
  targets.forEach((target, i) => {
    (pending[i] as Pending).notes = target.notes;
  });
  return counts;
}

/** What an import does, or would do, with one bank row. */
export interface ImportedRow {
  date: string;
  /** Signed cents. */
  amount: number;
  /** The bank's description. */
  description: string;
  /**
   * The payee's name, or the other account of a transfer. A plan has what the
   * transaction will have: a matched one keeps its own, and rules can change a
   * new one's.
   */
  payee: string;
  transfer: boolean;
  /** Only in a plan: the category the transaction will have, if any. */
  category?: string;
  notes: string | null;
  /**
   * `matched` links the row to a transaction that didn't have its import id.
   * `imported` rows are already in the budget; importing can still update
   * their transaction, e.g. with the category of a new rule.
   */
  status: 'new' | 'matched' | 'imported';
  /**
   * Only in a plan: the payee of a transaction with a new row's date and amount
   * that no row in the files accounts for. The bank may have reworded the row.
   */
  sameAs?: string;
  /** The transaction a matched row is linked to. */
  existing?: { date: string; notes: string | null };
}

export interface ImportResult {
  accounts: { account: string; rows: ImportedRow[] }[];
  /** How many new rows got the category that config/accounts.json fixes for their account key. */
  categorized: number;
}

/** An account's rows were refused. The accounts before it, in `result`, went through. */
export class ImportError extends Error {
  readonly result: ImportResult;

  constructor(message: string, result: ImportResult) {
    super(message);
    this.result = result;
  }
}

/**
 * What importing would do, without changing anything. Each account is planned
 * by itself, so a row that would match a transfer another account's rows
 * create shows as new. Needs an open budget.
 */
export const planImport = (ready: ReadyImport): Promise<ImportResult> => run(ready, true);

/** Import into the open budget. */
export const applyImport = (ready: ReadyImport): Promise<ImportResult> => run(ready, false);

/** The accounts an import touches whose interest shows only on their statements. */
export function touchedInterestAccounts({ accounts, config }: ReadyImport): InterestAccount[] {
  // The other side of a transfer counts too.
  const touched = new Set(
    accounts.flatMap(([account, pending]) => [
      account,
      ...pending.flatMap((p) => (p.transferTo ? [p.transferTo] : [])),
    ]),
  );
  return Object.entries(config.statementInterest)
    .filter(([account]) => touched.has(account))
    .map(([account, category]) => ({ account, category }));
}

async function run(ready: ReadyImport, dryRun: boolean): Promise<ImportResult> {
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
  const { categories, statementInterest } = ready.config;
  for (const name of new Set([...Object.values(categories), ...Object.values(statementInterest)])) {
    if (!categoryIds.has(name)) {
      throw new Error(`config/accounts.json names the category ${name}, which the budget lacks`);
    }
  }

  const done: ImportResult = { accounts: [], categorized: 0 };
  const outcome = dryRun ? await outcomes() : undefined;
  for (const [account, pending] of ready.accounts) {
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
          : { payee_name: payeeName(row.payee, ready.payees) }),
      }),
    );
    const result = await api.importTransactions(id, transactions, {
      dryRun,
      reimportDeleted: false,
      payeeNameNormalization: 'original',
    });
    if (result.errors?.length) {
      throw new ImportError(`${account}: ${JSON.stringify(result.errors)}`, done);
    }
    if (!dryRun) {
      // A matched row is in the bank's file, so it has cleared.
      for (const updated of result.updated) {
        await api.updateTransaction(updated, { cleared: true });
      }
      done.categorized += await setFixedCategories(id, pending, result.added, categoryIds);
    }
    // Rows that aren't in here are new.
    const found = new Map(result.updatedPreview.map((p) => [p.transaction.imported_id, p]));
    const rows = pending.map((p) => importedRow(p, found.get(p.importedId), ready.payees));
    if (outcome) {
      const transactionsNow = await api.getTransactions(id, '1900-01-01', '2100-12-31');
      const saved = new Map(transactionsNow.map((t) => [t.imported_id, t]));
      const inFiles = new Set<string | null | undefined>(pending.map((p) => p.importedId));
      const unaccounted = transactionsNow.filter(
        (t) => t.imported_id && !inFiles.has(t.imported_id),
      );
      for (const [i, row] of rows.entries()) {
        const { importedId, category } = pending[i] as Pending;
        const match = found.get(importedId);
        Object.assign(
          row,
          match
            ? outcome.existing(match, saved.get(importedId))
            : await outcome.new(transactions[i] as NewTransaction, category),
        );
        const same = unaccounted.find((t) => t.date === row.date && t.amount === row.amount);
        if (row.status === 'new' && same) {
          row.sameAs = outcome.describe(same).payee ?? 'a transaction without a payee';
        }
      }
    }
    done.accounts.push({ account, rows });
  }
  return done;
}

type Outcome = Partial<Pick<ImportedRow, 'payee' | 'transfer' | 'category'>>;

/** The payee and category ids of a transaction. */
interface Ids {
  payee?: string | null;
  category?: string | null;
}

/** Finds the payee and category that rows' transactions will have after an import. */
async function outcomes() {
  const payees = new Map((await api.getPayees()).map((p) => [p.id, p]));
  const payeeIds = new Map(
    [...payees.values()].filter((p) => !p.transfer_acct).map((p) => [p.name.toLowerCase(), p.id]),
  );
  const accountNames = new Map((await api.getAccounts()).map((a) => [a.id, a.name]));
  const categoryNames = new Map((await api.getCategories()).map((c) => [c.id, c.name]));

  const describe = (ids: Ids, fixedCategory?: string): Outcome => {
    // The import has yet to create a payee that isn't here, so the row's name stands.
    const payee = payees.get(ids.payee ?? '');
    if (payee?.transfer_acct) {
      return { payee: accountNames.get(payee.transfer_acct), transfer: true };
    }
    const category = fixedCategory ?? categoryNames.get(ids.category ?? '');
    return { ...(payee ? { payee: payee.name } : {}), ...(category ? { category } : {}) };
  };

  return {
    describe,

    /** For a new row: what the budget's rules make of it. */
    async new(
      { payee_name, ...transaction }: NewTransaction,
      fixedCategory: string | undefined,
    ): Promise<Outcome> {
      // A payee that the import has yet to create matches no rule on payees.
      const payee =
        transaction.payee ?? payeeIds.get(payee_name?.toLowerCase() ?? '') ?? 'not created yet';
      return describe(await runRules({ category: null, ...transaction, payee }), fixedCategory);
    },

    /** For any other row: its transaction's own, filled in from the row where it has none. */
    existing(match: Found, saved: Ids | undefined): Outcome {
      const own = ((match.existing || saved) ?? {}) as Ids;
      const added: Ids = match.ignored ? {} : match.transaction;
      return describe({
        payee: own.payee || added.payee,
        category: own.category || added.category,
      });
    },
  };
}

type Found = Awaited<ReturnType<typeof api.importTransactions>>['updatedPreview'][number];

function importedRow(
  { row, importedId, transferTo, notes }: Pending,
  found: Found | undefined,
  payees: ReadonlyMap<string, string>,
): ImportedRow {
  const updated = found?.existing as
    | {
        date: string;
        imported_id?: string | null;
        notes?: string | null;
      }
    | undefined;
  const existing = updated && updated.imported_id !== importedId ? updated : undefined;
  return {
    date: row.date,
    amount: row.amount,
    description: row.payee,
    payee: transferTo ?? payeeName(row.payee, payees),
    transfer: transferTo !== undefined,
    notes,
    status: !found ? 'new' : existing ? 'matched' : 'imported',
    ...(existing ? { existing: { date: existing.date, notes: existing.notes ?? null } } : {}),
  };
}

/**
 * Give an account's new rows the categories that config/accounts.json fixes,
 * after the import because its rules may have set others. Returns how many.
 */
async function setFixedCategories(
  accountId: string,
  pending: readonly Pending[],
  added: readonly string[],
  categoryIds: ReadonlyMap<string, string>,
): Promise<number> {
  const fixed = pending.filter((p) => p.category);
  if (fixed.length === 0 || added.length === 0) {
    return 0;
  }
  const byImportedId = new Map(fixed.map((p) => [p.importedId, p.category as string]));
  const dates = fixed.map((p) => p.row.date).sort();
  let count = 0;
  for (const t of await api.getTransactions(
    accountId,
    dates[0] as string,
    dates.at(-1) as string,
  )) {
    const category = t.imported_id ? byImportedId.get(t.imported_id) : undefined;
    if (category && added.includes(t.id) && !t.transfer_id) {
      await api.updateTransaction(t.id, { category: categoryIds.get(category) });
      count += 1;
    }
  }
  return count;
}
