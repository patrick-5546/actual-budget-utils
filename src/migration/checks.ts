import { payeeKey } from '../payees.ts';
import { daysBetween } from '../util/dates.ts';
import { type DatasetTransaction, STARTING_BALANCE_PAYEE } from './dataset.ts';
import type { SourceRow, TransferPair } from './pairing.ts';
import { dominantCategory, payeeRules, ruleHistory } from './rules.ts';

/**
 * Why a transfer pair is worth a look: an unpaired same-amount move in
 * another account that could be its real other half. Paired moves don't
 * count: swapping two complete pairs changes no balance, and their
 * descriptions usually show which way is right.
 */
export function transferCheck(
  pair: TransferPair,
  transfers: readonly SourceRow[],
  paired: ReadonlySet<string>,
  isCash: (account: string) => boolean,
  windowDays: number,
): string {
  return transfers
    .filter(
      (r) =>
        !paired.has(r.id) &&
        Math.abs(r.amount) === pair.in.amount &&
        r.account !== pair.out.account &&
        r.account !== pair.in.account &&
        (r.amount > 0 || isCash(r.account)) &&
        Math.min(daysBetween(r.date, pair.out.date), daysBetween(r.date, pair.in.date)) <=
          windowDays,
    )
    .map((r) => `could pair with unpaired ${r.date} ${r.account} ${JSON.stringify(r.description)}`)
    .join('; ');
}

export interface PayeeReview {
  /** Transactions that show this key's payee name; transfers show an account instead. */
  count: number;
  /** The category the migration's rule for the payee name sets, if any. */
  rule: string;
  /** Why the name is worth a look. */
  check: string;
}

/**
 * Per payee key: its use, its name's rule, and a note when its name keeps it
 * from getting the right rule, because the name groups it with keys of other
 * categories.
 */
export function payeeReview(
  transactions: readonly DatasetTransaction[],
  onBudget: ReadonlySet<string>,
): Map<string, PayeeReview> {
  const rules = payeeRules(transactions, onBudget);
  const uses = new Map<string, { name: string; count: number }>();
  const keysOfName = new Map<string, Set<string>>();
  for (const t of transactions) {
    if (!t.payee || !t.importedPayee || t.transferAccount || t.payee === STARTING_BALANCE_PAYEE) {
      continue;
    }
    const key = payeeKey(t.importedPayee);
    uses.set(key, { name: t.payee, count: (uses.get(key)?.count ?? 0) + 1 });
    keysOfName.set(t.payee, (keysOfName.get(t.payee) ?? new Set()).add(key));
  }
  const keyCategories = new Map<string, Map<string, number>>();
  for (const t of ruleHistory(transactions, onBudget)) {
    const key = payeeKey(t.importedPayee ?? '');
    const byCategory = keyCategories.get(key) ?? new Map<string, number>();
    byCategory.set(t.category as string, (byCategory.get(t.category as string) ?? 0) + 1);
    keyCategories.set(key, byCategory);
  }

  const review = new Map<string, PayeeReview>();
  for (const [key, { name, count }] of uses) {
    const rule = rules.get(name);
    const own = dominantCategory(keyCategories.get(key) ?? new Map());
    let check = '';
    if (own && rule && own.category !== rule.category) {
      check =
        `the ${name} rule files these as ${rule.category}, but ${own.count} of ${own.total} ` +
        `are ${own.category}: give this key its own name`;
    } else if (own && !rule && (keysOfName.get(name)?.size ?? 0) > 1) {
      check = `with its own name it gets a rule: ${own.category} (${own.count} of ${own.total})`;
    } else if (!/[a-z]/i.test(name)) {
      check = 'the name has no letters';
    }
    review.set(key, { count, rule: rule?.category ?? '', check });
  }
  return review;
}
