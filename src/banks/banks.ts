import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import type { CsvTable } from '../util/csv.ts';
import { type DateFormat, parseDate } from '../util/dates.ts';
import { parseCents } from '../util/money.ts';

export type BankId = 'chase' | 'capitalone' | 'bmo' | 'citi' | 'bilt' | 'wealthfront' | 'paypal';

/** One transaction from a bank file, from its account's point of view. */
export interface BankRow {
  /** `<bank>` or `<bank>:<id>`; mapped to an Actual account by config/accounts.json. */
  accountKey: string;
  /** ISO date: the transaction date, as Firefly imported it. */
  date: string;
  /** Signed cents: negative is money leaving the account. */
  amount: number;
  /** The bank's description, kept as Actual's imported payee. */
  payee: string;
  /** The bank's own transaction id, when the export has one. */
  bankId?: string;
  /**
   * The account key of the other side of a move between your own accounts
   * that the file itself identifies (a Wealthfront transfer, a PayPal Savings
   * move). Unmapped keys are moves inside one account and are dropped.
   */
  transferTo?: string;
}

export interface ParsedFile {
  bank: BankId;
  file: string;
  rows: BankRow[];
  /** Rows deliberately left out, by reason. */
  skipped: Record<string, number>;
  /** PayPal only: the balance before the file's first row. */
  openingBalance?: number;
}

interface Bank {
  id: BankId;
  /** Whether the file is this bank's export, judged by its header. */
  matches(header: readonly string[]): boolean;
  parse(fileName: string, table: CsvTable): ParsedFile;
}

const sameColumns = (header: readonly string[], expected: readonly string[]): boolean =>
  header.length === expected.length &&
  header.every((name, i) => name.trim().toLowerCase() === expected[i]?.toLowerCase());

const hasColumns = (header: readonly string[], expected: readonly string[]): boolean =>
  expected.every((name) => header.some((h) => h.trim().toLowerCase() === name.toLowerCase()));

function cell(row: Record<string, string>, column: string, rowNumber: number): string {
  const key = Object.keys(row).find((k) => k.trim().toLowerCase() === column.toLowerCase());
  if (key === undefined) {
    throw new Error(`Row ${rowNumber} has no ${column} column`);
  }
  return (row[key] ?? '').trim();
}

function date(value: string, format: DateFormat, rowNumber: number): string {
  try {
    return parseDate(value, format);
  } catch (error) {
    throw new Error(
      `Row ${rowNumber}: ${(error as Error).message}. If the file was opened and saved in ` +
        'Excel, download it again instead.',
    );
  }
}

function amount(value: string, rowNumber: number, column: string): number {
  try {
    return parseCents(value);
  } catch {
    throw new Error(`Row ${rowNumber} has an unreadable ${column} ${JSON.stringify(value)}`);
  }
}

/** Amount for exports that split it into a positive Debit and a Credit column. */
function debitCredit(
  row: Record<string, string>,
  rowNumber: number,
  { creditSigned }: { creditSigned: boolean },
): number {
  const debit = cell(row, 'Debit', rowNumber);
  const credit = cell(row, 'Credit', rowNumber);
  if (debit && credit) {
    throw new Error(`Row ${rowNumber} has both Debit (${debit}) and Credit (${credit})`);
  }
  if (debit) {
    return -Math.abs(amount(debit, rowNumber, 'Debit'));
  }
  if (credit) {
    const value = amount(credit, rowNumber, 'Credit');
    return creditSigned ? -value : Math.abs(value);
  }
  throw new Error(`Row ${rowNumber} has neither Debit nor Credit`);
}

const fileResult = (bank: BankId, fileName: string): ParsedFile => ({
  bank,
  file: basename(fileName),
  rows: [],
  skipped: {},
});

const skip = (result: ParsedFile, reason: string): void => {
  result.skipped[reason] = (result.skipped[reason] ?? 0) + 1;
};

const CHASE = [
  'Transaction Date',
  'Post Date',
  'Description',
  'Category',
  'Type',
  'Amount',
  'Memo',
];
const CAPITAL_ONE = [
  'Transaction Date',
  'Posted Date',
  'Card No.',
  'Description',
  'Category',
  'Debit',
  'Credit',
];
const CITI = ['Status', 'Date', 'Description', 'Debit', 'Credit', 'Member Name'];
const BILT = [
  'Transaction Date',
  'Posted Date',
  'Description',
  'Amount',
  'Card Last 4',
  'Name on Card',
  'Raw Merchant Name',
];
const BMO = ['TRANSACTION DATE', 'POSTING DATE', 'BILLING AMOUNT', 'MERCHANT', 'DEBIT/CREDIT FLAG'];
const WEALTHFRONT = ['Transaction date', 'Description', 'Type', 'Amount'];
const PAYPAL = ['Date', 'Name', 'Type', 'Status', 'Currency', 'Total', 'Balance', 'Transaction ID'];

const PAYPAL_HOLD_TYPES = new Set([
  'Account Hold for Open Authorization',
  'Reversal of General Account Hold',
]);
const PAYPAL_SAVINGS_TYPE = 'General GI/Open wallet Transaction';

export const BANKS: readonly Bank[] = [
  {
    id: 'chase',
    matches: (header) => sameColumns(header, CHASE),
    parse(fileName, table) {
      const digits = /^Chase(\d{4})_/i.exec(basename(fileName))?.[1];
      if (!digits) {
        throw new Error(
          `Chase file ${basename(fileName)} doesn't start with Chase<last 4 digits>_ as Chase names its exports`,
        );
      }
      const result = fileResult('chase', fileName);
      table.rows.forEach((row, i) => {
        const n = i + 2;
        result.rows.push({
          accountKey: `chase:${digits}`,
          date: date(cell(row, 'Transaction Date', n), 'n/j/Y', n),
          amount: amount(cell(row, 'Amount', n), n, 'Amount'),
          payee: cell(row, 'Description', n),
        });
      });
      return result;
    },
  },
  {
    id: 'capitalone',
    matches: (header) => sameColumns(header, CAPITAL_ONE),
    parse(fileName, table) {
      const result = fileResult('capitalone', fileName);
      table.rows.forEach((row, i) => {
        const n = i + 2;
        result.rows.push({
          accountKey: `capitalone:${cell(row, 'Card No.', n)}`,
          date: date(cell(row, 'Transaction Date', n), 'Y-m-d', n),
          amount: debitCredit(row, n, { creditSigned: false }),
          payee: cell(row, 'Description', n),
        });
      });
      return result;
    },
  },
  {
    id: 'citi',
    matches: (header) => sameColumns(header, CITI),
    parse(fileName, table) {
      const result = fileResult('citi', fileName);
      table.rows.forEach((row, i) => {
        const n = i + 2;
        if (cell(row, 'Status', n).toLowerCase() === 'pending') {
          skip(result, 'pending (imported once it clears)');
          return;
        }
        result.rows.push({
          accountKey: 'citi',
          date: date(cell(row, 'Date', n), 'n/j/Y', n),
          // Citi's Credit column is already negative.
          amount: debitCredit(row, n, { creditSigned: true }),
          payee: cell(row, 'Description', n),
        });
      });
      return result;
    },
  },
  {
    id: 'bilt',
    matches: (header) => sameColumns(header, BILT),
    parse(fileName, table) {
      const result = fileResult('bilt', fileName);
      table.rows.forEach((row, i) => {
        const n = i + 2;
        result.rows.push({
          accountKey: 'bilt',
          date: date(cell(row, 'Transaction Date', n), 'Y-m-d', n),
          // Bilt exports charges as positive amounts.
          amount: -amount(cell(row, 'Amount', n), n, 'Amount'),
          payee: cell(row, 'Description', n),
        });
      });
      return result;
    },
  },
  {
    id: 'bmo',
    matches: (header) => hasColumns(header, BMO),
    parse(fileName, table) {
      const result = fileResult('bmo', fileName);
      table.rows.forEach((row, i) => {
        const n = i + 2;
        result.rows.push({
          accountKey: 'bmo',
          date: date(cell(row, 'TRANSACTION DATE', n), 'n/j/Y', n),
          amount: amount(cell(row, 'BILLING AMOUNT', n), n, 'BILLING AMOUNT'),
          payee: cell(row, 'MERCHANT', n),
        });
      });
      return result;
    },
  },
  {
    id: 'wealthfront',
    matches: (header) => sameColumns(header, WEALTHFRONT),
    parse(fileName, table) {
      // Wealthfront names exports "<account name> - <period>.csv".
      const account = /^(.+?) - /.exec(basename(fileName))?.[1];
      if (!account) {
        throw new Error(
          `Wealthfront file ${basename(fileName)} isn't named "<account name> - <period>.csv"`,
        );
      }
      const result = fileResult('wealthfront', fileName);
      table.rows.forEach((row, i) => {
        const n = i + 2;
        const description = cell(row, 'Description', n);
        const parsed: BankRow = {
          accountKey: `wealthfront:${account}`,
          date: date(cell(row, 'Transaction date', n), 'n/j/Y', n),
          amount: amount(cell(row, 'Amount', n), n, 'Amount'),
          payee: description,
        };
        if (cell(row, 'Type', n) === 'Transfer') {
          // Moves between cash-account categories (buckets) and other
          // Wealthfront accounts both appear as Transfer rows.
          parsed.transferTo = `wealthfront:${description}`;
        }
        result.rows.push(parsed);
      });
      return result;
    },
  },
  {
    id: 'paypal',
    matches: (header) => hasColumns(header, PAYPAL),
    parse(fileName, table) {
      // Only the "Balance affecting" activity report reconciles row by row;
      // the other reports add authorizations that move no money.
      const result = fileResult('paypal', fileName);
      let previousBalance: number | undefined;
      table.rows.forEach((row, i) => {
        const n = i + 2;
        const currency = cell(row, 'Currency', n);
        if (currency !== 'USD') {
          throw new Error(`Row ${n} is in ${currency}; only USD is supported`);
        }
        const total = amount(cell(row, 'Total', n), n, 'Total');
        const balance = amount(cell(row, 'Balance', n), n, 'Balance');
        if (previousBalance === undefined) {
          result.openingBalance = balance - total;
        } else if (previousBalance + total !== balance) {
          throw new Error(
            `Row ${n}: the previous Balance plus Total doesn't equal Balance. Download ` +
              "PayPal's activity with Transaction type set to 'Balance affecting'.",
          );
        }
        previousBalance = balance;
        const type = cell(row, 'Type', n);
        if (PAYPAL_HOLD_TYPES.has(type)) {
          // The settled card transaction carries the real amount.
          skip(result, 'card hold or hold reversal');
          return;
        }
        const parsed: BankRow = {
          accountKey: 'paypal',
          date: date(cell(row, 'Date', n), 'n/j/Y', n),
          amount: total,
          payee: cell(row, 'Name', n) || type,
          bankId: cell(row, 'Transaction ID', n),
        };
        if (type === PAYPAL_SAVINGS_TYPE) {
          parsed.transferTo = 'paypal:savings';
        }
        result.rows.push(parsed);
      });
      return result;
    },
  },
];

/** Find the bank whose export has this header, or fail listing what was expected. */
export function detectBank(header: readonly string[], fileName: string): Bank {
  const matches = BANKS.filter((bank) => bank.matches(header));
  if (matches.length !== 1) {
    throw new Error(
      `${basename(fileName)}: ${matches.length === 0 ? 'no' : 'more than one'} bank export ` +
        `has the header ${JSON.stringify(header)}`,
    );
  }
  return matches[0] as Bank;
}

export function parseBankFile(fileName: string, table: CsvTable): ParsedFile {
  return detectBank(table.header, fileName).parse(fileName, table);
}

/**
 * A stable import id for each row, so re-importing a file adds nothing and a
 * repeated purchase in a later file isn't mistaken for an earlier one. Uses
 * the bank's own id when it has one (PayPal), otherwise a hash of the row's
 * account, date, amount, description, and its occurrence among identical
 * rows in the file.
 */
export function importedIds(rows: readonly BankRow[]): string[] {
  const seen = new Map<string, number>();
  return rows.map((row) => {
    if (row.bankId) {
      return row.bankId;
    }
    const key = [row.accountKey, row.date, row.amount, row.payee.toUpperCase()].join('|');
    const occurrence = seen.get(key) ?? 0;
    seen.set(key, occurrence + 1);
    const hash = createHash('sha256').update(`${key}|${occurrence}`).digest('hex').slice(0, 20);
    return `csv:${hash}`;
  });
}
