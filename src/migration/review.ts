import { join } from 'node:path';
import { MIGRATION_DIR } from '../config.ts';
import { type CsvRecord, readCsvFile as read, writeCsvFile as write } from '../util/csv.ts';

export const REVIEW_DIR = join(MIGRATION_DIR, 'review');
export const TRANSFERS_REVIEW_PATH = join(REVIEW_DIR, 'transfers.csv');
export const CATEGORIES_REVIEW_PATH = join(REVIEW_DIR, 'categories.csv');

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

/** `check` (transfers) and `review` (categories) are regenerated on every write. */
export type TransferReviewRow = CsvRecord<typeof TRANSFER_COLUMNS> & { check?: string };
export type CategoryReviewRow = CsvRecord<typeof CATEGORY_COLUMNS> & { review?: string };

export const readTransferReview = (): TransferReviewRow[] =>
  read(TRANSFERS_REVIEW_PATH, TRANSFER_COLUMNS);
export const writeTransferReview = (rows: readonly TransferReviewRow[]) =>
  write(TRANSFERS_REVIEW_PATH, rows, ['check', ...TRANSFER_COLUMNS]);

export interface TransferOverrides {
  /** `out_id|in_id` of pairs the reviewer unlinked (`link` set to `no`). */
  unlinked: Set<string>;
  /** `out_id|in_id` of every pair marked `link` = `yes`, including ones added by hand. */
  linked: Set<string>;
}

export function transferOverrides(): TransferOverrides {
  const rows = readTransferReview();
  const key = (row: TransferReviewRow) => `${row.out_id}|${row.in_id}`;
  return {
    unlinked: new Set(rows.filter((r) => /^(n|no|false|0)$/i.test(r.link.trim())).map(key)),
    linked: new Set(rows.filter((r) => /^(y|yes|true|1)$/i.test(r.link.trim())).map(key)),
  };
}

export const readCategoryReview = (): CategoryReviewRow[] =>
  read(CATEGORIES_REVIEW_PATH, CATEGORY_COLUMNS);
export const writeCategoryReview = (rows: readonly CategoryReviewRow[]) =>
  write(CATEGORIES_REVIEW_PATH, rows, ['review', ...CATEGORY_COLUMNS]);
