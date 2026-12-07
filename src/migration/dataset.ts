import { randomUUID } from 'node:crypto';
import type { FireflySnapshot } from '../firefly/snapshot.ts';
import { payeeName } from '../payees.ts';
import { formatCents, parseCents } from '../util/money.ts';
import type { MigrationAccount, MigrationConfig } from './config.ts';
import { pairTransfers, type SourceRow, type TransferPair } from './pairing.ts';
import type { TransferOverrides } from './review.ts';
import type { Sources } from './sources.ts';

export const STARTING_BALANCES_CATEGORY = 'Starting Balances';
export const STARTING_BALANCE_PAYEE = 'Starting Balance';
export const TRANSFER_DECISION = 'transfer:';
export const UNCATEGORIZED_DECISION = 'uncategorized';
/** Separates the parts of a split decision, e.g. `Salary 188.80; Discretionary 188.80`. */
export const SPLIT_SEPARATOR = ';';

/** One Actual transaction, with names that the loader resolves to ids. */
export interface DatasetTransaction {
  id: string;
  /** The SourceRow it came from, or `counterpart:<id>` for a transfer's created side. */
  sourceId: string;
  account: string;
  date: string;
  amount: number;
  /** Payee name; null for transfers. */
  payee: string | null;
  /** For transfers: the other account's name and transaction id. */
  transferAccount: string | null;
  transferId: string | null;
  /** Null for a split transaction, whose parts have the categories. */
  category: string | null;
  /** A split transaction's parts: signed cents that add up to `amount`. */
  splits?: { amount: number; category: string }[];
  importedPayee: string | null;
  notes: string | null;
  importedId: string | null;
}

export interface DatasetBudget {
  month: string;
  category: string;
  amount: number;
}

export interface Dataset {
  accounts: MigrationAccount[];
  categoryGroups: { name: string; categories: string[] }[];
  incomeCategories: string[];
  transactions: DatasetTransaction[];
  budgets: DatasetBudget[];
  budgetType: MigrationConfig['budgetType'];
  /** Categories whose balance rolls over (see MigrationConfig). */
  rolloverCategories: string[];
  /** When the categories with budget amounts start rolling over, if ever. */
  rolloverFrom: string | null;
  pairs: TransferPair[];
  /** Rows that need a reviewed decision (Firefly workarounds, uncategorized rows). */
  reviewRows: SourceRow[];
  /** Review rows without a decision or suggestion yet; migrated uncategorized. */
  undecided: SourceRow[];
  /** Categories that only appear in review decisions, added to the new-category group. */
  addedCategories: string[];
}

export interface Decisions {
  /**
   * Row id → decision (category name, `transfer:<account>`, `uncategorized`,
   * or a split): review rows, and any other row the reviewer overrides.
   */
  byRow: Map<string, string>;
  /** Transfer pairs the reviewer unlinked or linked by hand. */
  transfers: TransferOverrides;
  /** Payee key → payee name. */
  payees: ReadonlyMap<string, string>;
}

/** The pairs and review rows, which the review files are generated from. */
export function reviewScope(
  sources: Sources,
  config: MigrationConfig,
  overrides: TransferOverrides,
): { pairs: TransferPair[]; reviewRows: SourceRow[] } {
  const cash = new Set(config.accounts.filter((a) => a.kind === 'cash').map((a) => a.name));
  const transfers = sources.firefly.filter((r) => r.fireflyCategory === config.transfersCategory);
  const paired = pairTransfers(
    transfers,
    (account) => cash.has(account),
    config.transferWindowDays,
  );
  const pairs = paired.pairs.filter((p) => !overrides.unlinked.has(`${p.out.id}|${p.in.id}`));
  const pairedIds = new Set(pairs.flatMap((p) => [p.out.id, p.in.id]));
  // Pairs the reviewer added to transfers.csv by hand.
  const byId = new Map(sources.firefly.map((r) => [r.id, r]));
  for (const key of overrides.linked) {
    const [outId = '', inId = ''] = key.split('|');
    const out = byId.get(outId);
    const incoming = byId.get(inId);
    if (pairedIds.has(outId) || pairedIds.has(inId)) {
      continue;
    }
    if (!out || !incoming || out.amount !== -incoming.amount || out.account === incoming.account) {
      throw new Error(`transfers.csv links ${key}, which aren't two halves of one transfer`);
    }
    pairs.push({ out, in: incoming });
    pairedIds.add(outId);
    pairedIds.add(inId);
  }
  const reviewRows = sources.firefly.filter(
    (r) =>
      !r.openingBalance &&
      !pairedIds.has(r.id) &&
      (r.fireflyCategory === config.transfersCategory ||
        r.fireflyCategory === null ||
        (r.amount < 0 && config.reviewWithdrawalCategories.includes(r.fireflyCategory))),
  );
  return { pairs, reviewRows };
}

/**
 * The parts of a split decision, `<category> <amount>; <category> <amount>`:
 * unsigned amounts that add up to the row's.
 */
function parseSplit(row: SourceRow, decision: string): { amount: number; category: string }[] {
  const parts = decision.split(SPLIT_SEPARATOR).map((part) => {
    const match = /^(.+?)\s+(\d+(?:\.\d{1,2})?)$/.exec(part.trim());
    if (!match) {
      throw new Error(
        `${row.id}: split part ${JSON.stringify(part.trim())} isn't "<category> <amount>"`,
      );
    }
    return {
      category: match[1] as string,
      amount: Math.sign(row.amount) * parseCents(match[2] as string),
    };
  });
  const total = parts.reduce((sum, part) => sum + part.amount, 0);
  if (total !== row.amount) {
    throw new Error(
      `${row.id}: the split adds up to ${formatCents(Math.abs(total))}, not ${formatCents(Math.abs(row.amount))}`,
    );
  }
  return parts;
}

/** Turn the sources and the reviewed decisions into the transactions, categories and budgets to load. */
export function buildDataset(
  snapshot: FireflySnapshot,
  config: MigrationConfig,
  sources: Sources,
  decisions: Decisions,
): Dataset {
  const accounts = new Map(config.accounts.map((a) => [a.name, a]));
  const known = new Set([
    ...config.categoryGroups.flatMap((g) => g.categories),
    ...config.incomeCategories,
    STARTING_BALANCES_CATEGORY,
  ]);
  const added = new Set<string>();
  const category = (name: string): string => {
    if (!known.has(name)) {
      added.add(name);
    }
    return name;
  };
  const payee = (description: string): string => payeeName(description, decisions.payees);
  const account = (name: string): MigrationAccount => {
    const found = accounts.get(name);
    if (!found) {
      throw new Error(`Account ${JSON.stringify(name)} isn't in config/migration.json`);
    }
    return found;
  };
  /** The category an on-budget side of a transfer needs when the other side is off budget. */
  const transferCategory = (from: string, to: string, amount: number): string | null =>
    !account(from).offBudget && account(to).offBudget
      ? category(amount < 0 ? config.offBudgetOutflowCategory : config.offBudgetInflowCategory)
      : null;

  const transactions: DatasetTransaction[] = [];
  const pushTransfer = (row: SourceRow, other: string, otherRow?: SourceRow) => {
    const id = randomUUID();
    const otherId = randomUUID();
    transactions.push({
      id,
      sourceId: row.id,
      account: row.account,
      date: row.date,
      amount: row.amount,
      payee: null,
      transferAccount: other,
      transferId: otherId,
      category: transferCategory(row.account, other, row.amount),
      importedPayee: row.description,
      notes: row.notes,
      importedId: row.importedId,
    });
    transactions.push({
      id: otherId,
      sourceId: otherRow?.id ?? `counterpart:${row.id}`,
      account: other,
      date: otherRow?.date ?? row.date,
      amount: -row.amount,
      payee: null,
      transferAccount: row.account,
      transferId: id,
      category: transferCategory(other, row.account, -row.amount),
      importedPayee: otherRow?.description ?? null,
      notes: otherRow?.notes ?? null,
      importedId: otherRow?.importedId ?? null,
    });
  };

  const { pairs, reviewRows } = reviewScope(sources, config, decisions.transfers);
  for (const pair of pairs) {
    pushTransfer(pair.out, pair.in.account, pair.in);
  }
  const pairedIds = new Set(pairs.flatMap((p) => [p.out.id, p.in.id]));
  const reviewIds = new Set(reviewRows.map((r) => r.id));
  const undecided: SourceRow[] = [];
  /** The Actual category for a Firefly one, which categoryByPayee may split by payee. */
  const fireflyCategory = (name: string, payeeName: string): string => {
    const byPayee = config.categoryByPayee[name];
    return category(byPayee ? (byPayee[payeeName] ?? (byPayee['*'] as string)) : name);
  };

  for (const row of [...sources.firefly, ...sources.raw]) {
    if (pairedIds.has(row.id)) {
      continue;
    }
    if (row.transferTo) {
      pushTransfer(row, row.transferTo);
      continue;
    }
    // Any row can be given a decision; review rows need one.
    const decision = decisions.byRow.get(row.id)?.trim();
    let categoryName: string | null = null;
    let splits: DatasetTransaction['splits'];
    if (row.openingBalance) {
      categoryName = STARTING_BALANCES_CATEGORY;
    } else if (decision) {
      if (decision.toLowerCase().startsWith(TRANSFER_DECISION)) {
        pushTransfer(row, account(decision.slice(TRANSFER_DECISION.length).trim()).name);
        continue;
      }
      if (decision.includes(SPLIT_SEPARATOR)) {
        splits = parseSplit(row, decision).map((s) => ({ ...s, category: category(s.category) }));
      } else if (decision.toLowerCase() !== UNCATEGORIZED_DECISION) {
        categoryName = category(decision);
      }
    } else if (reviewIds.has(row.id)) {
      undecided.push(row);
    } else if (row.fireflyCategory) {
      categoryName = fireflyCategory(row.fireflyCategory, payee(row.description));
    }
    transactions.push({
      id: randomUUID(),
      sourceId: row.id,
      account: row.account,
      date: row.date,
      amount: row.amount,
      payee: row.openingBalance ? STARTING_BALANCE_PAYEE : payee(row.description),
      transferAccount: null,
      transferId: null,
      category: categoryName,
      ...(splits ? { splits } : {}),
      importedPayee: row.openingBalance ? null : row.description,
      notes: row.notes,
      importedId: row.importedId,
    });
  }

  const budgets: DatasetBudget[] = [];
  for (const budget of snapshot.budgets) {
    for (const limit of budget.limits) {
      if (limit.currency && limit.currency !== 'USD') {
        continue;
      }
      if (limit.start.slice(0, 7) !== limit.end.slice(0, 7)) {
        throw new Error(`Budget ${budget.name} has a limit spanning ${limit.start}..${limit.end}`);
      }
      budgets.push({
        month: limit.start.slice(0, 7),
        category: category(budget.name),
        amount: parseCents(limit.amount),
      });
    }
  }

  const addedCategories = [...added].sort();
  const categoryGroups = config.categoryGroups.map((g) => ({
    ...g,
    categories: [...g.categories],
  }));
  if (addedCategories.length > 0) {
    const group = categoryGroups.find((g) => g.name === config.newCategoryGroup);
    if (group) {
      group.categories.push(...addedCategories);
    } else {
      categoryGroups.push({ name: config.newCategoryGroup, categories: addedCategories });
    }
  }
  return {
    accounts: config.accounts,
    categoryGroups,
    incomeCategories: config.incomeCategories,
    transactions,
    budgets,
    budgetType: config.budgetType,
    rolloverCategories: config.rolloverCategories.map(category),
    rolloverFrom: config.rolloverFrom ?? null,
    pairs,
    reviewRows,
    undecided,
    addedCategories,
  };
}
