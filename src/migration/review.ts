import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { CONFIG_DIR, MIGRATION_DIR } from '../config.ts';
import { parseCsv, toCsv } from '../util/csv.ts';

/** Raw description key → payee name. Kept after the migration: the importer uses it too. */
export const PAYEES_PATH = join(CONFIG_DIR, 'payees.csv');
export const REVIEW_DIR = join(MIGRATION_DIR, 'review');
export const TRANSFERS_REVIEW_PATH = join(REVIEW_DIR, 'transfers.csv');
export const CATEGORIES_REVIEW_PATH = join(REVIEW_DIR, 'categories.csv');

const PAYEE_COLUMNS = ['key', 'payee', 'count', 'example'] as const;
const TRANSFER_COLUMNS = [
  'link',
  'out_id',
  'in_id',
  'amount',
  'out_date',
  'out_account',
  'out_description',
  'in_date',
  'in_account',
  'in_description',
] as const;
const CATEGORY_COLUMNS = [
  'id',
  'date',
  'account',
  'amount',
  'description',
  'notes',
  'firefly_category',
  'suggestion',
  'decision',
] as const;

type Row<Columns extends readonly string[]> = Record<Columns[number], string>;
export type PayeeRow = Row<typeof PAYEE_COLUMNS>;
export type TransferReviewRow = Row<typeof TRANSFER_COLUMNS>;
export type CategoryReviewRow = Row<typeof CATEGORY_COLUMNS>;

function read<Columns extends readonly string[]>(
  path: string,
  columns: Columns,
): Row<Columns>[] {
  if (!existsSync(path)) {
    return [];
  }
  const { header, rows } = parseCsv(readFileSync(path, 'utf8'));
  const missing = columns.filter((c) => !header.includes(c));
  if (missing.length > 0) {
    throw new Error(`${path} is missing column(s) ${missing.join(', ')}`);
  }
  return rows as Row<Columns>[];
}

function write(path: string, rows: readonly Record<string, unknown>[], columns: readonly string[]) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, toCsv(rows, columns), { mode: 0o600 });
}

export const readPayees = (path = PAYEES_PATH): PayeeRow[] => read(path, PAYEE_COLUMNS);
export const writePayees = (rows: readonly PayeeRow[]) => write(PAYEES_PATH, rows, PAYEE_COLUMNS);

/** Payee key → payee name, skipping keys whose name is still blank. */
export function payeeMap(path = PAYEES_PATH): Map<string, string> {
  return new Map(
    readPayees(path).flatMap((row) => (row.payee.trim() ? [[row.key, row.payee.trim()]] : [])),
  );
}

export const readTransferReview = (): TransferReviewRow[] =>
  read(TRANSFERS_REVIEW_PATH, TRANSFER_COLUMNS);
export const writeTransferReview = (rows: readonly TransferReviewRow[]) =>
  write(TRANSFERS_REVIEW_PATH, rows, TRANSFER_COLUMNS);

/** Pairs the reviewer unlinked (`link` set to `no`), as `out_id|in_id`. */
export function unlinkedPairs(): Set<string> {
  return new Set(
    readTransferReview()
      .filter((row) => /^(n|no|false|0)$/i.test(row.link.trim()))
      .map((row) => `${row.out_id}|${row.in_id}`),
  );
}

export const readCategoryReview = (): CategoryReviewRow[] =>
  read(CATEGORIES_REVIEW_PATH, CATEGORY_COLUMNS);
export const writeCategoryReview = (rows: readonly CategoryReviewRow[]) =>
  write(CATEGORIES_REVIEW_PATH, rows, CATEGORY_COLUMNS);
