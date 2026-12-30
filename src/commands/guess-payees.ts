import { withBudget } from '../actual/client.ts';
import { defaultLlmProvider, type LlmProvider } from '../config.ts';
import { withLlm } from '../llm/llm.ts';
import { facts, print, styled, table } from '../util/output.ts';
import {
  budgetPayees,
  guessPayees,
  inReviewOrder,
  nameFromBudget,
  namesInUse,
  type PayeeGuess,
  unnamedPayees,
} from '../workflow/payee-guesses.ts';
import { addPayees, payeeRows } from '../workflow/payees.ts';
import { readBankFiles } from './import.ts';

const CHECK: Record<PayeeGuess['status'], string> = {
  existing: 'guess: existing name',
  new: 'guess: new name',
  past: 'from Actual',
  unclear: 'needs a name',
};

/**
 * Name the payees in bank CSV files that config/payees.csv doesn't list, from
 * the budget's past transactions or by asking the LLM, and add them to it.
 */
export async function guessAndSavePayees(
  paths: string[],
  options: {
    since?: string;
    until?: string;
    llm?: LlmProvider;
    model?: string;
    dryRun?: boolean;
  },
): Promise<void> {
  const provider = options.llm ?? defaultLlmProvider();
  const ready = readBankFiles(paths, options);
  const listed = new Set(payeeRows().map((row) => row.key));
  const unnamed = unnamedPayees(ready);
  const asked = unnamed.filter(({ key }) => !listed.has(key));
  const blank = unnamed.length - asked.length;
  const stillBlank = `${blank} listed in config/payees.csv without one`;
  if (asked.length === 0) {
    console.log(
      blank > 0
        ? `No new payees, but some still need a name: ${stillBlank}.`
        : 'Every payee already has a name in config/payees.csv.',
    );
    return;
  }
  const budget = await withBudget(budgetPayees);
  const names = namesInUse(ready.payees.values(), budget);
  const { named, others } = nameFromBudget(asked, budget, names);
  const guesses = inReviewOrder([
    ...(others.length > 0
      ? await withLlm(provider, options.model, (llm) =>
          guessPayees(others, llm, {
            existing: names,
            report: (message) => console.error(message),
          }),
        )
      : []),
    ...named,
  ]);
  const added = options.dryRun
    ? 0
    : addPayees(
        guesses.map(({ key, payee, description, status }) => ({
          check: CHECK[status],
          key,
          payee,
          example: description,
        })),
      );
  const unclear = guesses.filter(({ status }) => status === 'unclear').length;
  const skipped = asked.length - guesses.length;
  print(
    options.dryRun ? 'Dry run: nothing will change.' : '',
    guesses.length > 0
      ? table(
          [{ title: 'Bank description', max: 50 }, { title: 'Name', max: 40 }, { title: 'Check' }],
          guesses.map(({ description, payee, status }) => [
            description,
            payee || styled('–', 'dim'),
            status === 'new' || status === 'past' ? CHECK[status] : styled(CHECK[status], 'yellow'),
          ]),
        )
      : '',
    facts([
      ['Added', options.dryRun ? [] : `${added} at the top of config/payees.csv, to review`],
      [
        'Need a name',
        [...(unclear > 0 ? [`${unclear} of these`] : []), ...(blank > 0 ? [stillBlank] : [])],
      ],
      ['Skipped', skipped > 0 ? `${skipped} that got no answer; run this again` : []],
    ]),
  );
}
