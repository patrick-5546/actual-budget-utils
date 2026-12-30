import { daysBetween } from '../util/dates.ts';

/** A card's foreign transaction fee is this share of the purchase it's charged on. */
const FEE_RATE = 0.03;
/** Most days a fee posts after its purchase. */
const FEE_DAYS = 2;
/** Most days a refund comes after its purchase. */
export const REFUND_DAYS = 90;

export const isForeignFee = (description: string): boolean =>
  /foreign transaction fee/i.test(description);

interface Row {
  id: string;
  account: string;
  date: string;
  /** Signed cents. */
  amount: number;
  payee: string;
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

/**
 * The purchase a refund returns, so the refund can share its category: in
 * the same account, from the same payee, for the same amount, in the
 * REFUND_DAYS before it. The latest such purchase wins. A payee that is
 * really many people (e.g. Venmo) can match the wrong one, so callers have
 * the result checked.
 */
export function refundPurchase<T extends Row>(refund: T, rows: readonly T[]): T | undefined {
  if (refund.amount <= 0 || !refund.payee) {
    return undefined;
  }
  return rows
    .filter(
      (row) =>
        row.account === refund.account &&
        row.payee === refund.payee &&
        row.amount === -refund.amount &&
        row.date <= refund.date &&
        daysBetween(row.date, refund.date) <= REFUND_DAYS,
    )
    .sort((a, b) => b.date.localeCompare(a.date))[0];
}
