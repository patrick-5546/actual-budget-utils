import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { AccountsConfig } from '../config.ts';
import type { Llm } from '../llm/llm.ts';
import { parseCents } from '../util/money.ts';
import {
  applyImport,
  ImportError,
  type ImportResult,
  planImport,
  type ReadyImport,
  readImport,
  touchedInterestAccounts,
} from '../workflow/import.ts';
import { addInterest, interestDue } from '../workflow/interest.ts';
import {
  budgetPayees,
  guessPayees,
  inReviewOrder,
  nameFromBudget,
  namesInUse,
  type PayeeGuess,
  unnamedPayees,
} from '../workflow/payee-guesses.ts';
import { addPayees, payeeMap, payeeRows, titleCase } from '../workflow/payees.ts';

/** What the page's calls work with. */
export interface GuiContext {
  withBudget: <T>(fn: () => Promise<T>) => Promise<T>;
  withLlm: <T>(fn: (llm: Llm) => Promise<T>) => Promise<T>;
  /** Read again for every call, so that edits apply without a restart. */
  loadConfig: () => AccountsConfig;
  payeesPath?: string;
}

/** The page sends everything with every call, so nothing is kept here. */
const Files = z.object({
  files: z.array(z.object({ name: z.string(), text: z.string() })),
  since: z.iso.date().optional(),
  /** Names given to new payees, which importing saves. */
  names: z
    .array(
      z.object({
        key: z.string().min(1),
        payee: z.string(),
        example: z.string(),
        /** The name came from the budget, so it follows a rename there. */
        past: z.boolean().default(false),
      }),
    )
    .default([]),
});
type Names = z.infer<typeof Files>['names'];
const Import = Files.extend({ version: z.string() });
const Interest = z.object({
  account: z.string(),
  month: z.string().regex(/^\d{4}-\d{2}$/),
  amount: z.string(),
});

export interface PayeeToName extends PayeeGuess {
  /** The name if it's left blank: the tidied bank description. */
  fallback: string;
}

export interface NewPayees {
  payees: PayeeToName[];
  /** The names already in use. */
  names: string[];
  /** Why there are no guesses, if the LLM failed. */
  problem?: string;
}

export interface Preview extends Pick<ImportResult, 'accounts'> {
  leftOut: ReadyImport['leftOut'];
  venmoNotes?: ReadyImport['venmoNotes'];
  /** The new payees named from the budget, with their names as they are now. */
  past: { key: string; payee: string }[];
  /** Differs whenever the import would do something else. */
  version: string;
}

export type ImportOutcome =
  /** The budget or config/ changed since the preview, so nothing was imported. */
  { changed: Preview } | { imported: Preview; interest: { account: string; months: string[] }[] };

export interface RecordedInterest {
  date: string;
  /** Signed cents. */
  balance: number;
}

function describe(
  { leftOut, venmoNotes }: ReadyImport,
  { accounts }: ImportResult,
  names: Names,
): Preview {
  const version = createHash('sha256').update(JSON.stringify(accounts)).digest('hex');
  const past = names.flatMap((name) => (name.past ? [{ key: name.key, payee: name.payee }] : []));
  return { accounts, leftOut, venmoNotes, past, version };
}

/** A name as typed, or the tidied bank description if it was left blank. */
const cleanName = (key: string, name: string) => name.replace(/\s+/g, ' ').trim() || titleCase(key);

/** Run tasks one after another: the Actual API can only have one budget open. */
function oneAtATime(): <T>(task: () => Promise<T>) => Promise<T> {
  let last: Promise<unknown> = Promise.resolve();
  return (task) => {
    const result = last.then(task);
    last = result.catch(() => {});
    return result;
  };
}

/** The import page's calls, by name. Each takes a parsed JSON body. */
export function importApi({ withBudget, withLlm, loadConfig, payeesPath }: GuiContext) {
  const queue = oneAtATime();
  const budgetJob = <T>(fn: () => Promise<T>) => queue(() => withBudget(fn));
  const read = ({ files, since, names }: z.infer<typeof Files>) => {
    const given = names.map(({ key, payee }) => [key, cleanName(key, payee)] as const);
    const payees = new Map([...given, ...payeeMap(payeesPath)]);
    return readImport(files, { config: loadConfig(), payees, since });
  };

  /** The names, with those from the budget as they are now. Needs an open budget. */
  const upToDate = async (names: Names): Promise<Names> => {
    const past = names.filter((name) => name.past);
    if (past.length === 0) {
      return names;
    }
    const budget = await budgetPayees();
    const { named } = nameFromBudget(
      past.map(({ key, example }) => ({ key, descriptions: [example] })),
      budget,
      namesInUse(payeeMap(payeesPath).values(), budget),
    );
    const now = new Map(named.map(({ key, payee }) => [key, payee]));
    return names.map((name) => ({ ...name, payee: now.get(name.key) ?? name.payee }));
  };

  return {
    /** The payees without a name, with the budget's names for them or the LLM's guesses. */
    async payees(body: unknown): Promise<NewPayees> {
      const ready = read(Files.parse(body));
      const unnamed = unnamedPayees(ready);
      if (unnamed.length === 0) {
        return { payees: [], names: [] };
      }
      const budget = await budgetJob(budgetPayees);
      const names = namesInUse(ready.payees.values(), budget);
      const { named, others } = nameFromBudget(unnamed, budget, names);
      // The LLM couldn't tell the ones listed without a name before.
      const listed = new Set(payeeRows(payeesPath).map(({ key }) => key));
      const asked = others.filter(({ key }) => !listed.has(key));
      let guesses: PayeeGuess[] = [];
      let problem: string | undefined;
      if (asked.length > 0) {
        try {
          guesses = await withLlm((llm) =>
            guessPayees(asked, llm, { existing: names, report: () => {} }),
          );
        } catch (error) {
          problem = (error as Error).message;
        }
      }
      const guessed = new Set(guesses.map(({ key }) => key));
      const unclear = others
        .filter(({ key }) => !guessed.has(key))
        .map(({ key, descriptions }) => ({
          key,
          description: descriptions[0] ?? key,
          payee: '',
          status: 'unclear' as const,
        }));
      const payees = inReviewOrder([...guesses, ...named, ...unclear]).map((p) => ({
        ...p,
        fallback: titleCase(p.key),
      }));
      return { payees, names, problem };
    },

    /** What importing would do. */
    async preview(body: unknown): Promise<Preview> {
      const files = Files.parse(body);
      return budgetJob(async () => {
        const names = await upToDate(files.names);
        const ready = read({ ...files, names });
        return describe(ready, await planImport(ready), names);
      });
    },

    /**
     * Save the names to config/payees.csv and import, unless that would do
     * something else than the preview with this version said.
     */
    async import(body: unknown): Promise<ImportOutcome> {
      const { version, ...files } = Import.parse(body);
      return budgetJob(async () => {
        const names = await upToDate(files.names);
        const ready = read({ ...files, names });
        const plan = describe(ready, await planImport(ready), names);
        if (plan.version !== version) {
          return { changed: plan };
        }
        addPayees(
          names.map(({ key, payee, example }) => ({
            key,
            payee: cleanName(key, payee),
            example,
            check: '',
          })),
          payeesPath,
        );
        let result: ImportResult;
        try {
          result = await applyImport(ready);
        } catch (error) {
          const done = error instanceof ImportError ? error.result.accounts : [];
          throw done.length > 0
            ? new Error(
                `${(error as Error).message}\nOnly these accounts were imported: ` +
                  done.map(({ account }) => account).join(', '),
              )
            : error;
        }
        const interest: { account: string; months: string[] }[] = [];
        for (const due of touchedInterestAccounts(ready)) {
          const months = await interestDue(due);
          if (months.length > 0) {
            interest.push({ account: due.account, months });
          }
        }
        return { imported: describe(ready, result, names), interest };
      });
    },

    /** Record a month's interest from a statement. */
    async interest(body: unknown): Promise<RecordedInterest> {
      const { account, month, amount } = Interest.parse(body);
      const category = loadConfig().statementInterest[account];
      if (!category) {
        throw new Error(`config/accounts.json has no statementInterest for ${account}`);
      }
      const cents = parseCents(amount);
      return budgetJob(async () => {
        if (!(await interestDue({ account, category })).includes(month)) {
          throw new Error(`${account} already has interest for ${month}`);
        }
        return addInterest({ account, category }, month, cents);
      });
    },
  };
}
