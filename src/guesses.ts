import * as api from '@actual-app/api';
import type { Llm } from './llm/llm.ts';
import { feePurchase, isForeignFee, refundPurchase } from './purchases.ts';
import { inBatches } from './util/batches.ts';
import { formatCents } from './util/money.ts';

const BATCH = 40;
const PARALLEL_BATCHES = 4;
export const GUESS_TAG = '#ai-guess';

export interface Transaction {
  id: string;
  date: string;
  account: string;
  /** Signed cents. */
  amount: number;
  payee: string;
  importedPayee: string;
  notes: string;
  /** The category's name, for transactions that have one. */
  category: string | null;
}

export interface Uncategorized {
  /** The transactions to guess a category for. */
  transactions: Transaction[];
  /** Every on-budget transaction, among which a fee or refund finds its purchase. */
  all: Transaction[];
  /** The names of the categories to choose from. */
  categories: string[];
}

export interface Guess {
  transaction: Transaction;
  /** None when nothing clearly fits. */
  category?: string;
  /** Whether someone should check it: all but the fee of a purchase that has a category. */
  review: boolean;
  /** The purchase a fee or refund gets its category from. */
  why: string;
}

/** Every on-budget transaction that takes a category, except in closed accounts. */
async function onBudgetTransactions(): Promise<Transaction[]> {
  const categoryName = new Map((await api.getCategories()).map((c) => [c.id, c.name]));
  const payeeName = new Map((await api.getPayees()).map((p) => [p.id, p.name]));
  const transactions: Transaction[] = [];
  for (const account of await api.getAccounts()) {
    if (account.offbudget || account.closed) {
      continue;
    }
    for (const t of await api.getTransactions(account.id, '1900-01-01', '2100-12-31')) {
      if (t.transfer_id || t.is_parent || t.starting_balance_flag) {
        continue;
      }
      transactions.push({
        id: t.id,
        date: t.date,
        account: account.name,
        amount: t.amount,
        payee: (t.payee && payeeName.get(t.payee)) || '',
        importedPayee: t.imported_payee ?? '',
        notes: t.notes ?? '',
        category: (t.category && categoryName.get(t.category)) || null,
      });
    }
  }
  return transactions;
}

/** The transactions that rules left uncategorized. Needs an open budget. */
export async function findUncategorized(since?: string): Promise<Uncategorized> {
  const all = await onBudgetTransactions();
  return {
    transactions: all.filter((t) => !t.category && (!since || t.date >= since)),
    all,
    categories: (await api.getCategories()).filter((c) => !c.hidden).map((c) => c.name),
  };
}

function prompt(
  transactions: readonly Transaction[],
  categories: readonly string[],
  hints: string | undefined,
): string {
  return [
    'You are categorizing personal finance transactions. For each transaction, pick the single',
    'best-fitting category from the allowed list, or "" if none clearly fits. A positive amount',
    'is money coming in: a refund or reimbursement gets the category of what it pays back.',
    '',
    'Allowed categories (use one exactly as written, or ""):',
    ...categories.map((c) => `- ${c}`),
    ...(hints
      ? ['', 'User hints (apply when relevant; answers still come from the list):', hints]
      : []),
    '',
    'Respond with ONLY a JSON object mapping each id to its category.',
    '',
    'Transactions:',
    ...transactions.map(
      (t) =>
        `- id=${t.id} | date=${t.date} | account=${JSON.stringify(t.account)} | ` +
        `amount=${formatCents(t.amount)} | payee=${JSON.stringify(t.payee)} | ` +
        `bank text=${JSON.stringify(t.importedPayee)} | notes=${JSON.stringify(t.notes)}`,
    ),
  ].join('\n');
}

async function ask(
  llm: Llm,
  transactions: readonly Transaction[],
  categories: readonly string[],
  { hints, report }: { hints?: string; report: (message: string) => void },
): Promise<Map<string, string>> {
  const allowed = new Set(categories);
  const answers = new Map<string, string>();
  report(`Asking ${llm.name} about ${transactions.length} transactions…`);
  let done = 0;
  await inBatches(transactions, { size: BATCH, parallel: PARALLEL_BATCHES }, async (batch) => {
    const answer = await llm.askJson(prompt(batch, categories, hints));
    for (const { id } of batch) {
      const choice = answer[id]?.trim() ?? '';
      if (allowed.has(choice)) {
        answers.set(id, choice);
      } else if (choice) {
        report(`  ignoring ${JSON.stringify(choice)}: not one of your categories`);
      }
    }
    done += batch.length;
    report(`  ${done} of ${transactions.length} done`);
  });
  return answers;
}

/**
 * Guess the categories of uncategorized transactions. A foreign transaction
 * fee and a refund get their purchase's category; the LLM is asked about the
 * rest. `withLlm` starts it only when needed. Needs no open budget.
 */
export async function guessCategories(
  { transactions, all, categories }: Uncategorized,
  options: {
    withLlm: <T>(fn: (llm: Llm) => Promise<T>) => Promise<T>;
    /** The user's guidance for the LLM. */
    hints?: string;
    /** Gets a message about each step. */
    report: (message: string) => void;
  },
): Promise<Guess[]> {
  const purchases = new Map<string, { purchase: Transaction; fee: boolean }>();
  for (const transaction of transactions) {
    const fee = isForeignFee(transaction.importedPayee);
    const purchase = fee ? feePurchase(transaction, all) : refundPurchase(transaction, all);
    if (purchase) {
      purchases.set(transaction.id, { purchase, fee });
    }
  }
  const asked = transactions.filter((t) => !purchases.has(t.id));
  const answers =
    asked.length > 0
      ? await options.withLlm((llm) => ask(llm, asked, categories, options))
      : new Map<string, string>();
  return transactions.map((transaction) => {
    const match = purchases.get(transaction.id);
    if (!match) {
      return { transaction, category: answers.get(transaction.id), review: true, why: '' };
    }
    const { purchase, fee } = match;
    return {
      transaction,
      category: purchase.category ?? answers.get(purchase.id),
      review: !(fee && purchase.category),
      why: `${fee ? 'fee on' : 'refund of'} ${purchase.date} ${purchase.payee}`,
    };
  });
}

/** A category to give a transaction, tagged #ai-guess if it's still to be reviewed. */
export interface Choice {
  id: string;
  category: string;
  tag: boolean;
}

/**
 * Save chosen categories, leaving alone any transaction that was deleted or
 * categorized in the meantime. Returns how many were saved. Needs an open budget.
 */
export async function saveCategories(choices: readonly Choice[]): Promise<number> {
  // Visible categories last, so they win over a hidden one of the same name.
  const categoryId = new Map(
    (await api.getCategories())
      .sort((a, b) => Number(b.hidden ?? false) - Number(a.hidden ?? false))
      .map((c) => [c.name, c.id]),
  );
  const uncategorized = new Map(
    (await onBudgetTransactions()).filter((t) => !t.category).map((t) => [t.id, t]),
  );
  let saved = 0;
  for (const { id, category, tag } of choices) {
    const transaction = uncategorized.get(id);
    if (!transaction) {
      continue;
    }
    if (!categoryId.has(category)) {
      throw new Error(`The budget has no category named ${JSON.stringify(category)}`);
    }
    const { notes } = transaction;
    await api.updateTransaction(id, {
      category: categoryId.get(category),
      ...(tag && !notes.includes(GUESS_TAG) ? { notes: `${notes} ${GUESS_TAG}`.trim() } : {}),
    });
    saved += 1;
  }
  return saved;
}
