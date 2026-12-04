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
