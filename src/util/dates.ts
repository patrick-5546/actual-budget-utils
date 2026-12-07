/** Date formats that bank exports use, in PHP notation as Firefly's importer named them. */
export type DateFormat = 'Y-m-d' | 'n/j/Y';

const PATTERNS: Record<DateFormat, RegExp> = {
  'Y-m-d': /^(?<y>\d{4})-(?<m>\d{2})-(?<d>\d{2})$/,
  'n/j/Y': /^(?<m>\d{1,2})\/(?<d>\d{1,2})\/(?<y>\d{4})$/,
};

/**
 * Parse `value` in `format` to an ISO `YYYY-MM-DD` date, refusing text that
 * doesn't match the format or isn't a real calendar date. A changed export
 * format then stops an import instead of producing wrong dates.
 */
export function parseDate(value: string, format: DateFormat): string {
  const groups = PATTERNS[format].exec(value.trim())?.groups;
  if (!groups?.y || !groups.m || !groups.d) {
    throw new Error(`Date ${JSON.stringify(value)} doesn't match the ${format} format`);
  }
  const year = Number(groups.y);
  const month = Number(groups.m);
  const day = Number(groups.d);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    throw new Error(`Date ${JSON.stringify(value)} isn't a calendar date`);
  }
  return date.toISOString().slice(0, 10);
}

/** The `YYYY-MM` month of an ISO date. */
export function monthOf(isoDate: string): string {
  return isoDate.slice(0, 7);
}

/** The `YYYY-MM` month before another. */
export function previousMonth(month: string): string {
  const [year = 0, number = 0] = month.split('-').map(Number);
  return number === 1 ? `${year - 1}-12` : `${year}-${String(number - 1).padStart(2, '0')}`;
}

/** The `YYYY-MM` month after another. */
export function nextMonth(month: string): string {
  const [year = 0, number = 0] = month.split('-').map(Number);
  return number === 12 ? `${year + 1}-01` : `${year}-${String(number + 1).padStart(2, '0')}`;
}

/** The last day of a `YYYY-MM` month, as an ISO date. */
export function monthEnd(month: string): string {
  const [year = 0, number = 0] = month.split('-').map(Number);
  return new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10);
}

const DAY_MS = 86_400_000;

/** Whole days between two ISO dates, in either order. */
export const daysBetween = (a: string, b: string): number =>
  Math.abs(Date.parse(a) - Date.parse(b)) / DAY_MS;
