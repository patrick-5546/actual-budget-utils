import * as api from '@actual-app/api';
import { type Target, withBudget } from '../actual/client.ts';
import { loadCategoryHints } from '../config.ts';
import { type Llm, withLlm } from '../llm/copilot.ts';
import { feePurchase, isForeignFee, refundPurchase } from '../purchases.ts';
import { inBatches } from '../util/batches.ts';
import { formatCents } from '../util/money.ts';
import { countLines, facts, print, styled, table } from '../util/output.ts';

const BATCH = 40;
const PARALLEL_BATCHES = 4;
export const GUESS_TAG = '#ai-guess';

interface Candidate {
  id: string;
  date: string;
  account: string;
  amount: number;
  payee: string;
  importedPayee: string;
  notes: string;
  /** The category's name, for transactions that have one. */
  category: string | null;
}

function prompt(rows: readonly Candidate[], categories: readonly string[]): string {
  const hints = loadCategoryHints();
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
    ...rows.map(
      (r) =>
        `- id=${r.id} | date=${r.date} | account=${JSON.stringify(r.account)} | ` +
        `amount=${formatCents(r.amount)} | payee=${JSON.stringify(r.payee)} | ` +
        `bank text=${JSON.stringify(r.importedPayee)} | notes=${JSON.stringify(r.notes)}`,
    ),
  ].join('\n');
}

async function guess(
  llm: Llm,
  rows: readonly Candidate[],
  categories: readonly string[],
): Promise<Map<string, string>> {
  const allowed = new Set(categories);
  const guesses = new Map<string, string>();
  console.error(`Asking Copilot about ${rows.length} transactions…`);
  let done = 0;
  await inBatches(rows, { size: BATCH, parallel: PARALLEL_BATCHES }, async (batch) => {
    const answer = await llm.askJson(prompt(batch, categories));
    for (const row of batch) {
      const choice = answer[row.id]?.trim() ?? '';
      if (allowed.has(choice)) {
        guesses.set(row.id, choice);
      } else if (choice) {
        console.error(`  ignoring ${JSON.stringify(choice)}: not one of your categories`);
      }
    }
    done += batch.length;
    console.error(`  ${done} of ${rows.length} done`);
  });
  return guesses;
}

/**
 * Ask Copilot to categorize the transactions that rules left uncategorized,
 * then set each guess and tag it #ai-guess so it can be reviewed in Actual
 * (filter on the tag; fixing one teaches Actual's payee rules). A foreign
 * transaction fee gets its purchase's category instead, tagged only when
 * that category is a guess too; a refund gets its purchase's, always tagged.
 */
export async function guessCategories(options: {
  since?: string;
  model: string;
  dryRun?: boolean;
  listModels?: boolean;
  local?: string;
}): Promise<void> {
  if (options.listModels) {
    await withLlm(options.model, async (llm) => {
      const models: string[][] = [];
      for (const model of await llm.listModels()) {
        models.push([model.id, model.name]);
      }
      print(table([{ title: 'Model' }, { title: 'Name' }], models));
    });
    return;
  }
  const target: Target = options.local
    ? { kind: 'local', budgetId: options.local }
    : { kind: 'server' };
  await withBudget(target, async () => {
    const allCategories = await api.getCategories();
    const categories = allCategories.filter((c) => !c.hidden);
    const categoryId = new Map(categories.map((c) => [c.name, c.id]));
    const categoryName = new Map(allCategories.map((c) => [c.id, c.name]));
    const payeeName = new Map((await api.getPayees()).map((p) => [p.id, p.name]));
    const rows: Candidate[] = [];
    for (const account of await api.getAccounts()) {
      if (account.offbudget || account.closed) {
        continue;
      }
      // All of it, so a refund finds a purchase from before --since.
      for (const t of await api.getTransactions(account.id, '1900-01-01', '2100-12-31')) {
        if (t.transfer_id || t.is_parent || t.starting_balance_flag) {
          continue;
        }
        rows.push({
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
    const candidates = rows.filter(
      (row) => !row.category && (!options.since || row.date >= options.since),
    );
    if (candidates.length === 0) {
      console.log('Every on-budget transaction already has a category.');
      return;
    }
    const purchases = new Map<string, { purchase: Candidate; fee: boolean }>();
    for (const row of candidates) {
      const fee = isForeignFee(row.importedPayee);
      const purchase = fee ? feePurchase(row, rows) : refundPurchase(row, rows);
      if (purchase) {
        purchases.set(row.id, { purchase, fee });
      }
    }
    const asked = candidates.filter((row) => !purchases.has(row.id));
    const guesses =
      asked.length > 0
        ? await withLlm(options.model, (llm) =>
            guess(
              llm,
              asked,
              categories.map((c) => c.name),
            ),
          )
        : new Map<string, string>();
    const decided = candidates.map((row) => {
      const match = purchases.get(row.id);
      const purchase = match?.purchase;
      const category = purchase
        ? (purchase.category ?? guesses.get(purchase.id))
        : guesses.get(row.id);
      // Only a fee whose purchase has a category is certain enough to skip review.
      const tagged = !(match?.fee && purchase?.category);
      const why = purchase
        ? `${match.fee ? 'fee on' : 'refund of'} ${purchase.date} ${purchase.payee}`
        : '';
      return { row, category, tagged, why };
    });
    if (!options.dryRun) {
      for (const { row, category, tagged } of decided) {
        if (category) {
          const notes =
            !tagged || row.notes.includes(GUESS_TAG)
              ? row.notes
              : `${row.notes} ${GUESS_TAG}`.trim();
          await api.updateTransaction(row.id, { category: categoryId.get(category), notes });
        }
      }
    }
    const perCategory = new Map<string, number>();
    for (const { category } of decided) {
      if (category) {
        perCategory.set(category, (perCategory.get(category) ?? 0) + 1);
      }
    }
    const set = decided.filter((d) => d.category).length;
    print(
      options.dryRun ? 'Dry run: nothing will change.' : '',
      table(
        [
          { title: 'Date' },
          { title: 'Account' },
          { title: 'Amount', align: 'right' },
          { title: 'Payee', max: 40 },
          { title: 'Category' },
          { title: 'Why' },
        ],
        decided.map(({ row, category, why }) => [
          row.date,
          row.account,
          formatCents(row.amount),
          row.payee,
          category ?? styled('no guess', 'yellow'),
          styled(why, 'dim'),
        ]),
      ),
      facts([
        ['Categorized', `${set} of ${candidates.length}`],
        ['By category', countLines([...perCategory].sort(([, a], [, b]) => b - a))],
        ['Review', options.dryRun || set === 0 ? [] : `search ${GUESS_TAG} in Actual`],
      ]),
    );
  });
}
