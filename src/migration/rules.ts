import type { FireflySnapshot } from '../firefly/snapshot.ts';
import type { MigrationConfig } from './config.ts';
import { type Dataset, type DatasetTransaction, STARTING_BALANCE_PAYEE } from './dataset.ts';

type ConditionField = 'imported_payee' | 'account' | 'payee';

/** An Actual rule with names in place of ids; the loader resolves them. */
export interface RuleSpec {
  /** Why the rule exists, for the build log. */
  origin: string;
  stage: 'pre' | 'default' | 'post';
  conditionsOp: 'and' | 'or';
  conditions: { field: ConditionField; op: 'is' | 'contains' | 'matches'; value: string }[];
  /** `category`: a category name; `payee`: a payee name or `transfer:<account>`. */
  actions: { field: 'category' | 'payee'; value: string }[];
}

/** Payees need at least this many transactions, mostly in one category, to get a rule. */
const PAYEE_RULE_MIN_COUNT = 2;
const PAYEE_RULE_MIN_SHARE = 0.8;

/** The category most of some history has, when it's consistent enough to be a rule. */
export interface Dominant {
  category: string;
  count: number;
  total: number;
}

export function dominantCategory(byCategory: ReadonlyMap<string, number>): Dominant | undefined {
  const total = [...byCategory.values()].reduce((a, b) => a + b, 0);
  const [category, count] = [...byCategory].sort((a, b) => b[1] - a[1])[0] ?? ['', 0];
  return total >= PAYEE_RULE_MIN_COUNT && count / total >= PAYEE_RULE_MIN_SHARE
    ? { category, count, total }
    : undefined;
}

/** The transactions payee rules learn from: categorized, on budget, with a real payee. */
export function ruleHistory(
  transactions: readonly DatasetTransaction[],
  onBudget: ReadonlySet<string>,
): DatasetTransaction[] {
  return transactions.filter(
    (t) => t.payee && t.category && t.payee !== STARTING_BALANCE_PAYEE && onBudget.has(t.account),
  );
}

/** Payee name → the category its rule sets: what Actual itself learns as you categorize. */
export function payeeRules(
  transactions: readonly DatasetTransaction[],
  onBudget: ReadonlySet<string>,
): Map<string, Dominant> {
  const counts = new Map<string, Map<string, number>>();
  for (const t of ruleHistory(transactions, onBudget)) {
    const byCategory = counts.get(t.payee as string) ?? new Map<string, number>();
    byCategory.set(t.category as string, (byCategory.get(t.category as string) ?? 0) + 1);
    counts.set(t.payee as string, byCategory);
  }
  return new Map(
    [...counts].flatMap(([payee, byCategory]) => {
      const rule = dominantCategory(byCategory);
      return rule ? [[payee, rule] as const] : [];
    }),
  );
}

/** Escape text for an Actual `matches` condition (which lowercases the pattern). */
export const escapeRegex = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The stable start of a transfer description: everything before the first digit, # or *. */
export function transferPrefix(description: string): string | null {
  const text = description.toUpperCase().replace(/\s+/g, ' ').trim();
  const prefix = (text.split(/[0-9#*]/)[0] ?? '').replace(/[\s\-_,.:;/]+$/, '').trim();
  return prefix.length >= 5 ? prefix : null;
}

const startsWithAny = (prefixes: Iterable<string>): string =>
  `^(${[...new Set(prefixes)].sort().map(escapeRegex).join('|')})`;

/**
 * The rules to create: Firefly's description → category rules, transfer rules
 * that recreate the account pairs the history shows, and payee → category
 * rules where a payee's history is consistent (what Actual itself learns as
 * you categorize).
 */
export function buildRules(
  snapshot: FireflySnapshot,
  config: MigrationConfig,
  dataset: Dataset,
): { rules: RuleSpec[]; notes: string[] } {
  const rules: RuleSpec[] = [];
  const notes: string[] = [];

  for (const rule of snapshot.rules) {
    const setCategory = rule.actions.filter((a) => a.type === 'set_category' && a.active);
    if (!rule.active || setCategory.length !== 1 || setCategory[0]?.value === null) {
      continue;
    }
    const target = setCategory[0]?.value ?? '';
    if (target === config.transfersCategory) {
      continue;
    }
    if (target in config.categoryByPayee) {
      notes.push(
        `Firefly rule ${JSON.stringify(rule.title)}: skipped, ${target} is split by payee ` +
          '(payee rules from the history take its place)',
      );
      continue;
    }
    const conditions: RuleSpec['conditions'] = [];
    for (const trigger of rule.triggers.filter((t) => t.active && t.value)) {
      const value = trigger.value ?? '';
      if (trigger.type === 'description_starts') {
        conditions.push({
          field: 'imported_payee',
          op: 'matches',
          value: `^${escapeRegex(value)}`,
        });
      } else if (trigger.type === 'description_ends') {
        conditions.push({
          field: 'imported_payee',
          op: 'matches',
          value: `${escapeRegex(value)}$`,
        });
      } else if (trigger.type === 'description_contains') {
        conditions.push({ field: 'imported_payee', op: 'contains', value });
      } else if (trigger.type === 'description_is') {
        conditions.push({ field: 'imported_payee', op: 'is', value });
      } else {
        notes.push(`Firefly rule ${JSON.stringify(rule.title)}: skipped ${trigger.type} trigger`);
      }
    }
    if (conditions.length > 0) {
      rules.push({
        origin: `Firefly rule ${JSON.stringify(rule.title)}`,
        stage: 'default',
        conditionsOp: rule.strict ? 'and' : 'or',
        conditions,
        actions: [{ field: 'category', value: target }],
      });
    }
  }

  // Transfer rules from the paired history, for accounts that are still open:
  // the side receiving money always knows where it came from; the paying side
  // only when its description names one account (not, e.g., three Chase cards).
  const open = new Set(config.accounts.filter((a) => !a.closed).map((a) => a.name));
  const receiving = new Map<string, Map<string, { other: string; date: string }>>();
  const paying = new Map<string, Map<string, Set<string>>>();
  for (const pair of dataset.pairs) {
    if (!open.has(pair.out.account) || !open.has(pair.in.account)) {
      continue;
    }
    const inPrefix = transferPrefix(pair.in.description);
    if (inPrefix) {
      const byPrefix = receiving.get(pair.in.account) ?? new Map();
      const previous = byPrefix.get(inPrefix);
      if (!previous || previous.date < pair.in.date) {
        byPrefix.set(inPrefix, { other: pair.out.account, date: pair.in.date });
      }
      receiving.set(pair.in.account, byPrefix);
    }
    const outPrefix = transferPrefix(pair.out.description);
    if (outPrefix) {
      const byPrefix = paying.get(pair.out.account) ?? new Map();
      byPrefix.set(outPrefix, (byPrefix.get(outPrefix) ?? new Set()).add(pair.in.account));
      paying.set(pair.out.account, byPrefix);
    }
  }
  const addTransferRules = (account: string, byOther: Map<string, string[]>) => {
    for (const [other, prefixes] of byOther) {
      rules.push({
        origin: `transfers between ${account} and ${other} in the history`,
        stage: 'default',
        conditionsOp: 'and',
        conditions: [
          { field: 'account', op: 'is', value: account },
          { field: 'imported_payee', op: 'matches', value: startsWithAny(prefixes) },
        ],
        actions: [{ field: 'payee', value: `transfer:${other}` }],
      });
    }
  };
  for (const [account, byPrefix] of receiving) {
    const byOther = new Map<string, string[]>();
    for (const [prefix, { other }] of byPrefix) {
      byOther.set(other, [...(byOther.get(other) ?? []), prefix]);
    }
    addTransferRules(account, byOther);
  }
  for (const [account, byPrefix] of paying) {
    const byOther = new Map<string, string[]>();
    for (const [prefix, others] of byPrefix) {
      if (others.size === 1) {
        const other = [...others][0] as string;
        byOther.set(other, [...(byOther.get(other) ?? []), prefix]);
      } else {
        notes.push(
          `No transfer rule for ${account} "${prefix}": it paid ${[...others].sort().join(', ')}`,
        );
      }
    }
    addTransferRules(account, byOther);
  }

  // Payee → category rules where the history is consistent.
  const onBudget = new Set(config.accounts.filter((a) => !a.offBudget).map((a) => a.name));
  const byPayee = payeeRules(dataset.transactions, onBudget);
  for (const [payee, rule] of [...byPayee].sort(([a], [b]) => a.localeCompare(b))) {
    rules.push({
      origin: `history: ${rule.count} of ${rule.total} ${payee} transactions are ${rule.category}`,
      stage: 'default',
      conditionsOp: 'and',
      conditions: [{ field: 'payee', op: 'is', value: payee }],
      actions: [{ field: 'category', value: rule.category }],
    });
  }
  return { rules, notes };
}
