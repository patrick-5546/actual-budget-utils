import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { importedIds, parseBankFile } from '../banks/banks.ts';
import {
  applyVenmoNotes,
  parseVenmoStatement,
  type VenmoNote,
  venmoBankNotes,
} from '../banks/venmo.ts';
import type { AccountsConfig } from '../config.ts';
import type { FireflySnapshot } from '../firefly/snapshot.ts';
import { parseCsv } from '../util/csv.ts';
import { daysBetween } from '../util/dates.ts';
import { parseCents } from '../util/money.ts';
import type { MigrationConfig } from './config.ts';
import type { SourceRow } from './pairing.ts';

/** How close a raw-file row's date must be to Firefly's copy of it. */
const SAME_ROW_DAYS = 3;

/** A raw bank file compared row by row with Firefly's copy of its account. */
export interface RawCheck {
  file: string;
  account: string;
  compared: number;
  /** The account balance the file implies on the cutoff (moves inside the account excluded). */
  fileBalance: number;
  onlyInFile: SourceRow[];
  onlyInFirefly: SourceRow[];
}

export interface Sources {
  /** Firefly rows to migrate (without the ones raw rows supersede). */
  firefly: SourceRow[];
  /** Rows only the raw files have: transfers Firefly dropped, opening balances. */
  raw: SourceRow[];
  /** Firefly rows replaced by a raw row describing the same transfer. */
  superseded: SourceRow[];
  skipped: Map<string, number>;
  rawChecks: RawCheck[];
  /** Venmo statement notes copied onto bank rows, and the ones that matched none. */
  venmo: { statements: number; notes: number; unmatched: VenmoNote[] };
}

/** The CSV files in `paths`, expanding folders (not recursively). */
export function csvFilesIn(paths: readonly string[]): string[] {
  return paths.flatMap((path) =>
    statSync(path).isDirectory()
      ? readdirSync(path)
          .filter((name) => /\.csv$/i.test(name))
          .sort()
          .map((name) => join(path, name))
      : [path],
  );
}

/** Collect every row the migration copies, from the snapshot and the raw files. */
export function collectSources(
  snapshot: FireflySnapshot,
  config: MigrationConfig,
  accountsConfig: AccountsConfig,
): Sources {
  const skipped = new Map<string, number>();
  const skip = (reason: string) => skipped.set(reason, (skipped.get(reason) ?? 0) + 1);
  const accountFor = new Map(
    config.accounts.flatMap((a) => (a.firefly ? [[a.firefly, a.name] as const] : [])),
  );
  const assets = new Set(snapshot.accounts.filter((a) => a.type === 'asset').map((a) => a.name));

  const firefly: SourceRow[] = [];
  for (const split of snapshot.splits) {
    if (split.date > config.cutoff) {
      skip('after the cutoff');
      continue;
    }
    const destination = split.destinationName ? accountFor.get(split.destinationName) : undefined;
    const source = split.sourceName ? accountFor.get(split.sourceName) : undefined;
    if (destination && source) {
      throw new Error(`Firefly ${split.type} ${split.journalId} is between two migrated accounts`);
    }
    const account = destination ?? source;
    if (!account) {
      const asset = [split.sourceName, split.destinationName].find((n) => n && assets.has(n));
      skip(`account not in config/migration.json (${asset ?? 'no asset account'})`);
      continue;
    }
    if (split.currency !== 'USD') {
      throw new Error(`Firefly transaction ${split.journalId} in ${account} is ${split.currency}`);
    }
    const cents = Math.abs(parseCents(split.amount));
    firefly.push({
      id: `ff:${split.journalId}`,
      source: 'firefly',
      account,
      date: split.date,
      amount: destination ? cents : -cents,
      description: split.description,
      notes: split.notes?.trim() || null,
      fireflyCategory: split.category,
      importedId: split.externalId?.trim() || null,
      openingBalance: split.type === 'opening balance',
    });
  }

  const statements = csvFilesIn(config.venmoStatements);
  const notes = venmoBankNotes(
    statements.flatMap((file) => parseVenmoStatement(readFileSync(file, 'utf8'))),
  );
  const unmatched = applyVenmoNotes(firefly, notes);

  const raw: SourceRow[] = [];
  const superseded = new Set<string>();
  const rawChecks: RawCheck[] = [];
  for (const path of config.rawFiles) {
    const file = basename(path);
    const parsed = parseBankFile(path, parseCsv(readFileSync(path, 'utf8')));
    const ids = importedIds(parsed.rows);
    const regular: SourceRow[] = [];
    let account: string | undefined;
    let fileBalance = parsed.openingBalance ?? 0;
    parsed.rows.forEach((row, i) => {
      if (row.date > config.cutoff) {
        return;
      }
      account = accountsConfig.accounts[row.accountKey];
      if (!account) {
        throw new Error(`${file}: account key ${row.accountKey} isn't in config/accounts.json`);
      }
      const sourceRow: SourceRow = {
        id: `raw:${file}:${i + 2}`,
        source: 'raw',
        account,
        date: row.date,
        amount: row.amount,
        description: row.payee,
        notes: null,
        fireflyCategory: null,
        importedId: ids[i] ?? null,
      };
      if (!row.transferTo) {
        regular.push(sourceRow);
        fileBalance += row.amount;
        return;
      }
      const target = accountsConfig.accounts[row.transferTo];
      if (!target) {
        skip(`${file}: move inside one account (${row.transferTo})`);
        return;
      }
      raw.push({ ...sourceRow, transferTo: target });
      fileBalance += row.amount;
      const copy = firefly.find(
        (r) =>
          !superseded.has(r.id) &&
          r.account === account &&
          r.amount === row.amount &&
          daysBetween(r.date, row.date) <= SAME_ROW_DAYS,
      );
      if (copy) {
        superseded.add(copy.id);
      }
    });
    const first = parsed.rows[0];
    if (parsed.openingBalance && first && account) {
      raw.push({
        id: `raw:${file}:opening`,
        source: 'raw',
        account,
        date: first.date,
        amount: parsed.openingBalance,
        description: 'Starting Balance',
        notes: `Balance before the first row of ${file}`,
        fireflyCategory: null,
        importedId: null,
        openingBalance: true,
      });
    }
    if (account) {
      const accountName = account;
      rawChecks.push({
        ...compareRows(
          file,
          accountName,
          regular,
          firefly.filter(
            (r) => r.account === accountName && !superseded.has(r.id) && !r.openingBalance,
          ),
        ),
        fileBalance,
      });
    }
  }

  return {
    firefly: firefly.filter((r) => !superseded.has(r.id)),
    raw,
    superseded: firefly.filter((r) => superseded.has(r.id)),
    skipped,
    rawChecks,
    venmo: { statements: statements.length, notes: notes.length, unmatched },
  };
}

/** Match a bank file's rows to Firefly's by amount and nearest date, one to one. */
function compareRows(
  file: string,
  account: string,
  fileRows: readonly SourceRow[],
  fireflyRows: readonly SourceRow[],
): Omit<RawCheck, 'fileBalance'> {
  const matched = new Set<string>();
  const onlyInFile: SourceRow[] = [];
  for (const row of [...fileRows].sort((a, b) => a.date.localeCompare(b.date))) {
    let best: SourceRow | undefined;
    for (const candidate of fireflyRows) {
      if (matched.has(candidate.id) || candidate.amount !== row.amount) {
        continue;
      }
      const gap = daysBetween(candidate.date, row.date);
      if (gap <= SAME_ROW_DAYS && (!best || gap < daysBetween(best.date, row.date))) {
        best = candidate;
      }
    }
    if (best) {
      matched.add(best.id);
    } else {
      onlyInFile.push(row);
    }
  }
  const firstDate = fileRows.map((r) => r.date).sort()[0] ?? '';
  return {
    file,
    account,
    compared: fileRows.length,
    onlyInFile,
    onlyInFirefly: fireflyRows.filter((r) => !matched.has(r.id) && r.date >= firstDate),
  };
}
