import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'csv-parse/sync';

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

/** One line of CSV, without its line ending. */
export function csvLine(cells: readonly string[]): string {
  return cells
    .map((cell) => (/[",\r\n]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell))
    .join(',');
}

/** CSV text without the rows that `remove` picks, and the others exactly as they were. */
export function withoutRows(text: string, remove: (cells: string[]) => boolean): string {
  // A row ends at the first line break outside quotes.
  const rows = text.match(/(?:"[^"]*"|[^"\n])*\n?/g) ?? [];
  return rows
    .filter((row) => {
      const [cells] = parse(row, { relax_column_count: true }) as string[][];
      return !(cells && remove(cells));
    })
    .join('');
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
