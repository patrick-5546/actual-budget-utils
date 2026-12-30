import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONFIG_DIR } from '../config.ts';
import { csvLine, parseCsv, readCsvFile, withoutRows } from '../util/csv.ts';

const PAYEES_PATH = join(CONFIG_DIR, 'payees.csv');

/** The rows of config/payees.csv, including those whose name is still blank. */
export function payeeRows(path = PAYEES_PATH): { key: string; payee: string }[] {
  return readCsvFile(path, ['key', 'payee'] as const);
}

/** Payee key → payee name, skipping keys whose name is still blank. */
export function payeeMap(path = PAYEES_PATH): Map<string, string> {
  return new Map(
    payeeRows(path).flatMap((row) => (row.payee.trim() ? [[row.key, row.payee.trim()]] : [])),
  );
}

export interface NewPayee {
  key: string;
  payee: string;
  /** What to look at when reviewing the row. Only for the reader. */
  check: string;
  /** A bank description with this key. Only for the reader. */
  example: string;
}

/**
 * Add payees at the top of config/payees.csv and leave the rest of the file as
 * it is. Keys it already lists are skipped, but a name replaces a blank one.
 * Returns how many were added.
 */
export function addPayees(payees: readonly NewPayee[], path = PAYEES_PATH): number {
  const listed = new Map(payeeRows(path).map((row) => [row.key, row.payee.trim()]));
  const added = payees.filter(({ key, payee }) => !listed.get(key) && (payee || !listed.has(key)));
  if (added.length === 0) {
    return 0;
  }
  const text = existsSync(path) ? readFileSync(path, 'utf8') : 'check,key,payee,example\n';
  const { header } = parseCsv(text);
  const [headerLine = '', newline = '\n'] = /^(.*?)(\r?\n|$)/.exec(text)?.slice(1) ?? [];
  const lines = added.map((payee) => {
    const cells: Record<string, string> = { ...payee };
    return csvLine(header.map((column) => cells[column] ?? ''));
  });
  const replaced = new Set(added.map(({ key }) => key).filter((key) => listed.has(key)));
  const rest = withoutRows(text.slice(headerLine.length + newline.length), (cells) =>
    replaced.has(cells[header.indexOf('key')] ?? ''),
  );
  writeFileSync(path, [headerLine, ...lines, rest].join(newline || '\n'));
  return added.length;
}

/** The payee name for a bank description: config/payees.csv's, or a tidied key. */
export function payeeName(description: string, payees: ReadonlyMap<string, string>): string {
  const key = payeeKey(description);
  return payees.get(key) ?? titleCase(key);
}

/**
 * Payee keys group a bank's raw descriptions of one merchant ("STARBUCKS #123
 * SEATTLE WA", "STARBUCKS #456 BELLEVUE WA" → "STARBUCKS") by dropping store
 * numbers, reference codes and what follows them. config/payees.csv maps each
 * key to a clean payee name.
 */
export function payeeKey(description: string): string {
  let text = description.toUpperCase().replace(/&AMP;/g, '&').replace(/\s+/g, ' ').trim();
  // "AMAZON MKTPL*AB12C3", "LYFT *2 RIDES": cut a starred code that contains a digit.
  text = text.replace(/\s*\*\s*\S*\d.*$/, '');
  // "COSTCO WHSE #1225 REDMOND WA", "ARCO#07060": cut a store number.
  text = text.replace(/\s*#\s*\d.*$/, '');
  // "VENMO-PAYMENT-1046616693517", "ACCTVERIFY-LD0C8F68B": drop hyphenated codes.
  text = text.replace(/-[A-Z0-9]*\d[A-Z0-9]*/g, '');
  const tokens = text.split(' ');
  const firstWithDigit = tokens.findIndex((token) => /\d/.test(token));
  if (firstWithDigit > 0) {
    tokens.length = firstWithDigit;
  } else if (firstWithDigit === 0) {
    tokens.length = 1;
  }
  const key = tokens
    .join(' ')
    .replace(/[\s\-_.,:;/]+$/, '')
    .trim();
  return key || description.toUpperCase().trim();
}

/** "PUGET SOUND ENERGY INC" → "Puget Sound Energy Inc": a readable fallback name. */
export function titleCase(text: string): string {
  return text
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .replace(
      /(^|[\s\-/(&])([a-z])/g,
      (_, before: string, letter: string) => before + letter.toUpperCase(),
    );
}
