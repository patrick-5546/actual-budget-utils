import * as api from '@actual-app/api';
import type { Llm } from '../llm/llm.ts';
import { inBatches } from '../util/batches.ts';
import type { ReadyImport } from './import.ts';
import { payeeKey } from './payees.ts';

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
  /** `past` is what the budget's transactions with this key already use. */
  status: 'existing' | 'new' | 'past' | 'unclear';
}

/** What a budget's transactions say about payees. */
export interface BudgetPayees {
  names: string[];
  /** Payee key → name, where every transaction with that key has the same payee. */
  byKey: ReadonlyMap<string, string>;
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

/**
 * Whether a payee's name is only its bank description, such as "Starbucks #123
 * Seattle Wa". Actual's own importer names payees that way.
 */
const isBankDescription = (name: string, description: string) =>
  name.toLowerCase() === description.replace(/\s+/g, ' ').trim().toLowerCase() &&
  /\d/.test(name) &&
  payeeKey(name) !== name.toUpperCase();

/** The payees that the open budget's transactions use. */
export async function budgetPayees(): Promise<BudgetPayees> {
  const names = new Map(
    (await api.getPayees()).flatMap((p) => (p.transfer_acct || !p.name ? [] : [[p.id, p.name]])),
  );
  const bankNamed = new Set<string>();
  const byKey = new Map<string, Set<string>>();
  for (const account of await api.getAccounts()) {
    for (const t of await api.getTransactions(account.id, '1900-01-01', '2100-12-31')) {
      const name = names.get(t.payee ?? '');
      if (!name || !t.imported_payee) {
        continue;
      }
      if (isBankDescription(name, t.imported_payee)) {
        bankNamed.add(name);
        continue;
      }
      const key = payeeKey(t.imported_payee);
      byKey.set(key, (byKey.get(key) ?? new Set()).add(name));
    }
  }
  return {
    names: [...names.values()].filter((name) => !bankNamed.has(name)),
    byKey: new Map(
      [...byKey].flatMap(([key, [name, other]]) => (name && !other ? [[key, name]] : [])),
    ),
  };
}

/** The names in use, once each: config/payees.csv's spelling wins over the budget's. */
export function namesInUse(listed: Iterable<string>, budget: BudgetPayees): string[] {
  const names = new Map([...budget.names, ...listed].map((name) => [name.toLowerCase(), name]));
  return [...names.values()].sort((a, b) => a.localeCompare(b));
}

/** Name the payees that the budget already has, and return the others to ask the LLM about. */
export function nameFromBudget(
  payees: readonly UnnamedPayee[],
  { byKey }: BudgetPayees,
  names: readonly string[],
): { named: PayeeGuess[]; others: UnnamedPayee[] } {
  const spelling = new Map(names.map((name) => [name.toLowerCase(), name]));
  const named = payees.flatMap(({ key, descriptions }) => {
    const past = byKey.get(key);
    const payee = past && (spelling.get(past.toLowerCase()) ?? past);
    return payee
      ? [{ key, description: descriptions[0] ?? key, payee, status: 'past' as const }]
      : [];
  });
  return { named, others: payees.filter(({ key }) => !byKey.has(key)) };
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

const STATUS_ORDER: readonly PayeeGuess['status'][] = ['existing', 'new', 'past', 'unclear'];

/** Existing names first, because a wrong one mixes two businesses, and blank ones last. */
export function inReviewOrder(guesses: readonly PayeeGuess[]): PayeeGuess[] {
  return guesses.toSorted(
    (a, b) =>
      STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) ||
      a.payee.localeCompare(b.payee) ||
      a.key.localeCompare(b.key),
  );
}

/**
 * Ask the LLM to name payees, with an existing name where it's the same
 * business. Payees it skipped are left out.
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
  return guesses;
}

/**
 * Name payees from the budget's past transactions, then by asking the LLM about
 * the others. If the LLM fails, the budget's names still come back.
 */
export async function nameNewPayees(
  payees: readonly UnnamedPayee[],
  options: {
    budget: BudgetPayees;
    /** The names in use, as `namesInUse` lists them. */
    names: readonly string[];
    withLlm: (fn: (llm: Llm) => Promise<PayeeGuess[]>) => Promise<PayeeGuess[]>;
    /** Keys that the LLM couldn't tell before, so it isn't asked about them. */
    unclear?: ReadonlySet<string>;
    /** Gets a message about each step. */
    report?: (message: string) => void;
  },
): Promise<{ guesses: PayeeGuess[]; unanswered: UnnamedPayee[]; error?: Error }> {
  const { budget, names, withLlm, unclear, report = () => {} } = options;
  const { named, others } = nameFromBudget(payees, budget, names);
  const asked = others.filter(({ key }) => !unclear?.has(key));
  let guesses: PayeeGuess[] = [];
  let error: Error | undefined;
  if (asked.length > 0) {
    try {
      guesses = await withLlm((llm) => guessPayees(asked, llm, { existing: names, report }));
    } catch (thrown) {
      error = thrown as Error;
    }
  }
  const answered = new Set(guesses.map(({ key }) => key));
  return {
    guesses: inReviewOrder([...guesses, ...named]),
    unanswered: others.filter(({ key }) => !answered.has(key)),
    ...(error ? { error } : {}),
  };
}
