import { withBudget } from '../actual/client.ts';
import { defaultLlmProvider, type LlmProvider, loadCategoryHints } from '../config.ts';
import { withLlm } from '../llm/llm.ts';
import { formatCents } from '../util/money.ts';
import { facts, print, styled, table } from '../util/output.ts';
import {
  findUncategorized,
  GUESS_TAG,
  guessCategories,
  saveCategories,
} from '../workflow/category-guesses.ts';

/**
 * Guess the categories that rules left out, save them and tag them #ai-guess,
 * so they can be reviewed in Actual (filter on the tag). The budget is closed
 * while the LLM works.
 */
export async function guessAndSaveCategories(options: {
  since?: string;
  llm?: LlmProvider;
  model?: string;
  dryRun?: boolean;
}): Promise<void> {
  const provider = options.llm ?? defaultLlmProvider();
  const uncategorized = await withBudget(() => findUncategorized(options.since));
  if (uncategorized.transactions.length === 0) {
    console.log('Every on-budget transaction already has a category.');
    return;
  }
  const guesses = await guessCategories(uncategorized, {
    withLlm: (fn) => withLlm(provider, options.model, fn),
    hints: loadCategoryHints(),
    report: (message) => console.error(message),
  });
  const choices = guesses.flatMap(({ transaction, category, review }) =>
    category ? [{ id: transaction.id, category, tag: review }] : [],
  );
  const saved =
    options.dryRun || choices.length === 0
      ? choices.length
      : await withBudget(() => saveCategories(choices));
  const changed = choices.length - saved;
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
      guesses.map(({ transaction, category, why }) => [
        transaction.date,
        transaction.account,
        formatCents(transaction.amount),
        transaction.payee,
        category ?? styled('no guess', 'yellow'),
        styled(why, 'dim'),
      ]),
    ),
    facts([
      ['Categorized', `${saved} of ${guesses.length}`],
      ['Left alone', changed > 0 ? `${changed} that changed in the meantime` : []],
      ['Review', options.dryRun || saved === 0 ? [] : `search ${GUESS_TAG} in Actual`],
    ]),
  );
}
