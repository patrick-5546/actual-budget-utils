import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { parse } from 'csv-parse/sync';
import { stringify } from 'csv-stringify/sync';

export interface CsvTable {
  header: string[];
  rows: Record<string, string>[];
}

/**
 * Parse CSV text (with or without a byte-order mark) into its header and one
 * record per non-blank data row. Header names and cells are kept verbatim;
 * callers trim where a bank pads values.
 */
export function parseCsv(text: string): CsvTable {
  const records: string[][] = parse(text, { bom: true, relax_column_count: true });
  const [header, ...data] = records;
  if (!header) {
    throw new Error('CSV is empty (no header row)');
  }
  const rows: Record<string, string>[] = [];
  data.forEach((cells, index) => {
    if (cells.every((cell) => cell.trim() === '')) {
      return;
    }
    if (cells.length !== header.length) {
      throw new Error(
        `Row ${index + 2} has ${cells.length} column(s) but the header has ${header.length}`,
      );
    }
    rows.push(Object.fromEntries(header.map((name, i) => [name, cells[i] ?? ''])));
  });
  return { header, rows };
}

/** Serialize records to CSV with the given column order. */
export function toCsv(
  rows: readonly Record<string, unknown>[],
  columns: readonly string[],
): string {
  return stringify(rows as Record<string, unknown>[], { header: true, columns: [...columns] });
}

/** A CSV record with the given columns. */
export type CsvRecord<Columns extends readonly string[]> = Record<Columns[number], string>;

/** Read a private CSV file that must have `columns`; a missing file reads as empty. */
export function readCsvFile<Columns extends readonly string[]>(
  path: string,
  columns: Columns,
): CsvRecord<Columns>[] {
  if (!existsSync(path)) {
    return [];
  }
  const { header, rows } = parseCsv(readFileSync(path, 'utf8'));
  const missing = columns.filter((c) => !header.includes(c));
  if (missing.length > 0) {
    throw new Error(`${path} is missing column(s) ${missing.join(', ')}`);
  }
  return rows as CsvRecord<Columns>[];
}

/** Write a private CSV file (owner-only permissions). */
export function writeCsvFile(
  path: string,
  rows: readonly Record<string, unknown>[],
  columns: readonly string[],
): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, toCsv(rows, columns), { mode: 0o600 });
}
