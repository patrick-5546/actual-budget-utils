import { parse } from 'csv-parse/sync';
import { daysBetween } from '../util/dates.ts';
import { parseCents } from '../util/money.ts';

/**
 * Venmo statements aren't imported as an account (the balance stays at $0
 * when every payment is cashed out and outgoing payments come straight from
 * the bank). Their notes say what the bank's "Venmo - Cashout" and
 * "Venmo - Payment" rows were, so they're copied onto those rows instead.
 */
export interface VenmoRow {
  date: string;
  type: string;
  note: string;
  from: string;
  to: string;
  /** Signed cents from your point of view: negative is money you paid or cashed out. */
  amount: number;
  fundingSource: string;
}

/** What a bank row created by Venmo should be annotated with. */
export interface VenmoNote {
  date: string;
  /** Signed cents on the bank account's side. */
  amount: number;
  note: string;
}

const HEADER = ['ID', 'Datetime', 'Type', 'Note', 'From', 'To', 'Amount (total)', 'Funding Source'];

function headerIndex(records: readonly string[][]): number {
  return records.findIndex((cells) => HEADER.every((name) => cells.includes(name)));
}

/** Whether CSV text is a Venmo account statement. */
export function isVenmoStatement(text: string): boolean {
  const records: string[][] = parse(text, { bom: true, relax_column_count: true, to_line: 10 });
  return headerIndex(records) !== -1;
}

export function parseVenmoStatement(text: string): VenmoRow[] {
  const records: string[][] = parse(text, { bom: true, relax_column_count: true });
  const at = headerIndex(records);
  const header = records[at];
  if (!header) {
    throw new Error("This isn't a Venmo statement (no ID, Datetime, ... header)");
  }
  const column = (cells: readonly string[], name: string) =>
    (cells[header.indexOf(name)] ?? '').trim();
  return records
    .slice(at + 1)
    .filter((cells) => column(cells, 'ID') && !/cancel|fail/i.test(column(cells, 'Status')))
    .map((cells) => {
      const date = column(cells, 'Datetime').slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        throw new Error(`Venmo row ${column(cells, 'ID')} has an unreadable date`);
      }
      return {
        date,
        type: column(cells, 'Type'),
        note: column(cells, 'Note'),
        from: column(cells, 'From'),
        to: column(cells, 'To'),
        amount: parseCents(column(cells, 'Amount (total)')),
        fundingSource: column(cells, 'Funding Source'),
      };
    });
}

/**
 * The notes for the bank rows Venmo created: a payment funded by the bank
 * appears there as the same outgoing amount; a cashout appears as an
 * incoming amount, described by the payments received since the last one.
 */
export function venmoBankNotes(rows: readonly VenmoRow[]): VenmoNote[] {
  const notes: VenmoNote[] = [];
  let received: string[] = [];
  for (const row of [...rows].sort((a, b) => a.date.localeCompare(b.date))) {
    const isTransfer = /transfer/i.test(row.type);
    const charge = /charge/i.test(row.type);
    if (isTransfer && row.amount < 0) {
      notes.push({
        date: row.date,
        amount: -row.amount,
        note: received.length > 0 ? `Venmo ${received.join('; ')}` : 'Venmo cashout',
      });
      received = [];
    } else if (row.amount > 0 && !isTransfer) {
      received.push(`from ${charge ? row.to : row.from}: ${row.note}`);
    } else if (row.amount < 0 && row.fundingSource && !/venmo balance/i.test(row.fundingSource)) {
      notes.push({
        date: row.date,
        amount: row.amount,
        note: `Venmo to ${charge ? row.from : row.to}: ${row.note}`,
      });
    }
  }
  return notes;
}

/**
 * Copy each note onto the nearest unannotated bank row that mentions Venmo
 * and has the same amount within `maxDays`. Returns the notes that matched
 * no row.
 */
export function applyVenmoNotes(
  rows: { date: string; amount: number; description: string; notes: string | null }[],
  notes: readonly VenmoNote[],
  maxDays = 4,
): VenmoNote[] {
  const annotated = new Set<number>();
  const unmatched: VenmoNote[] = [];
  for (const note of notes) {
    let best = -1;
    rows.forEach((row, i) => {
      if (
        annotated.has(i) ||
        row.amount !== note.amount ||
        !/venmo/i.test(row.description) ||
        daysBetween(row.date, note.date) > maxDays
      ) {
        return;
      }
      const current = rows[best];
      if (!current || daysBetween(row.date, note.date) < daysBetween(current.date, note.date)) {
        best = i;
      }
    });
    const row = rows[best];
    if (!row) {
      unmatched.push(note);
      continue;
    }
    annotated.add(best);
    if (!row.notes?.includes(note.note)) {
      row.notes = row.notes ? `${row.notes} | ${note.note}` : note.note;
    }
  }
  return unmatched;
}
