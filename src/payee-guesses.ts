import type { ReadyImport } from './import.ts';
import type { Llm } from './llm/llm.ts';
import { payeeKey } from './payees.ts';
import { inBatches } from './util/batches.ts';

/** One question names this many, so one business gets one name; with many more, LLMs skip some. */
const GROUP = 200;
const EXAMPLES = 3;

export interface UnnamedPayee {
  key: string;
  /** A few of the bank descriptions with this key. */
  descriptions: string[];
}

export interface PayeeGuess {
  key: string;
  /** One of the bank descriptions with this key. */
  description: string;
  /** Blank when it's unclear who the payee is. */
  payee: string;
  status: 'existing' | 'new' | 'unclear';
}

/** The payees in bank files that config/payees.csv has no name for. */
export function unnamedPayees({ accounts, payees }: ReadyImport): UnnamedPayee[] {
  const unnamed = new Map<string, Set<string>>();
  for (const { row, transferTo } of accounts.flatMap(([, rows]) => rows)) {
    const key = payeeKey(row.payee);
    if (transferTo || payees.has(key)) {
      continue;
    }
    const descriptions = unnamed.get(key) ?? new Set();
    if (descriptions.size < EXAMPLES) {
      descriptions.add(row.payee);
    }
    unnamed.set(key, descriptions);
  }
  return [...unnamed].map(([key, descriptions]) => ({ key, descriptions: [...descriptions] }));
}

function prompt(payees: readonly UnnamedPayee[], names: Iterable<string>): string {
  return [
    'You are naming the payees of personal bank transactions. Each payee below has a key, which',
    'is the part its bank descriptions share, and some of those descriptions. Give the name of',
    'the business or person that every description with that key belongs to.',
    '',
    '- If it is the same business as one of the existing names, answer that name exactly as',
    "  written. If you aren't sure that it is the same business, give it a name of its own.",
    '- Otherwise answer a short, clean name, spelled as the business spells it, without store',
    '  numbers, places, legal suffixes such as LLC, or the payment service it was paid through.',
    '- Give payees that are the same business the same name.',
    '- Answer "" if you can\'t tell who the payee is. Don\'t guess what an abbreviation means.',
    '',
    'Existing names:',
    ...[...names].map((name) => `- ${name}`),
    '',
    'Respond with ONLY a JSON object mapping each id to its name.',
    '',
    'Payees:',
    ...payees.map(
      ({ key, descriptions }, i) =>
        `- id=${i + 1} | key=${JSON.stringify(key)} | descriptions=${JSON.stringify(descriptions)}`,
    ),
  ].join('\n');
}

const STATUS_ORDER: readonly PayeeGuess['status'][] = ['existing', 'new', 'unclear'];

/**
 * Ask the LLM to name payees, with an existing name where it's the same
 * business. Those come first: a wrong one mixes two businesses. Payees the LLM
 * skipped are left out.
 */
export async function guessPayees(
  payees: readonly UnnamedPayee[],
  llm: Llm,
  options: {
    existing: Iterable<string>;
    /** Gets a message about each step. */
    report: (message: string) => void;
  },
): Promise<PayeeGuess[]> {
  const existing = new Set([...options.existing].map((name) => name.toLowerCase()));
  // Every name so far, by its lowercase form, so that case alone doesn't make two of one.
  const names = new Map([...options.existing].map((name) => [name.toLowerCase(), name]));
  const guesses: PayeeGuess[] = [];
  options.report(`Asking ${llm.name} about ${payees.length} payees…`);
  await inBatches(payees, { size: GROUP, parallel: 1 }, async (group) => {
    const answer = await llm.askJson(prompt(group, names.values()));
    group.forEach(({ key, descriptions }, i) => {
      const name = answer[i + 1]?.replace(/\s+/g, ' ').trim();
      if (name === undefined) {
        return;
      }
      const id = name.toLowerCase();
      if (name && !names.has(id)) {
        names.set(id, name);
      }
      guesses.push({
        key,
        description: descriptions[0] ?? key,
        payee: names.get(id) ?? '',
        status: !name ? 'unclear' : existing.has(id) ? 'existing' : 'new',
      });
    });
  });
  return guesses.sort(
    (a, b) =>
      STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) ||
      a.payee.localeCompare(b.payee) ||
      a.key.localeCompare(b.key),
  );
}
