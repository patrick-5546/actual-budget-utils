import { daysBetween } from './util/dates.ts';

/** A card's foreign transaction fee is this share of the purchase it's charged on. */
const FEE_RATE = 0.03;
/** Most days a fee posts after its purchase. */
const FEE_DAYS = 2;

export const isForeignFee = (bankText: string): boolean =>
  /foreign transaction fee/i.test(bankText);

interface Row {
  id: string;
  account: string;
  date: string;
  /** Signed cents. */
  amount: number;
  importedPayee: string;
}

/**
 * The purchase a foreign transaction fee was charged on, so the fee can
 * share its category: in the same account, on the fee's day or shortly
 * before, with the fee within a cent of 3% of it. A refunded fee matches
 * the refund. The latest such purchase wins.
 */
export function feePurchase<T extends Row>(fee: T, rows: readonly T[]): T | undefined {
  return rows
    .filter(
      (row) =>
        row.account === fee.account &&
        !isForeignFee(row.importedPayee) &&
        Math.sign(row.amount) === Math.sign(fee.amount) &&
        row.date <= fee.date &&
        daysBetween(row.date, fee.date) <= FEE_DAYS &&
        Math.abs(Math.abs(row.amount) * FEE_RATE - Math.abs(fee.amount)) <= 1,
    )
    .sort((a, b) => b.date.localeCompare(a.date))[0];
}
