import * as api from '@actual-app/api';

/** The parts of a transaction that rules read and set. */
interface RuleTransaction {
  payee?: string | null;
  category?: string | null;
}

/**
 * Run the budget's rules on a transaction without saving it. The API has no
 * method for this, only its internals. Needs an open budget.
 */
export async function runRules(transaction: RuleTransaction): Promise<RuleTransaction> {
  // The package only sets `internal` on opening a budget, which the `api` namespace misses.
  const { internal } = (api as unknown as { default: typeof api }).default;
  if (!internal) {
    throw new Error('No budget is open');
  }
  return internal.send('rules-run', { transaction: transaction as never });
}
