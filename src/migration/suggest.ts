import { loadAccountsConfig, loadCategoryHints } from '../config.ts';
import { readSnapshot } from '../firefly/snapshot.ts';
import type { Llm } from '../llm/copilot.ts';
import {
  PAYEES_PATH,
  type PayeeRow,
  payeeKey,
  readPayees,
  titleCase,
  writePayees,
} from '../payees.ts';
import { daysBetween } from '../util/dates.ts';
import { formatCents, parseCents } from '../util/money.ts';
import { payeeReview, transferCheck } from './checks.ts';
import { loadMigrationConfig, type MigrationAccount, type MigrationConfig } from './config.ts';
import {
  buildDataset,
  type Dataset,
  reviewScope,
  TRANSFER_DECISION,
  UNCATEGORIZED_DECISION,
} from './dataset.ts';
import type { SourceRow, TransferPair } from './pairing.ts';
import {
  CATEGORIES_REVIEW_PATH,
  type CategoryReviewRow,
  readCategoryReview,
  readTransferReview,
  TRANSFERS_REVIEW_PATH,
  type TransferOverrides,
  type TransferReviewRow,
  transferOverrides,
  writeCategoryReview,
  writeTransferReview,
} from './review.ts';
import { collectSources, type Sources } from './sources.ts';

const PAYEE_BATCH = 120;
const CATEGORY_BATCH = 40;
const RELATED_DAYS = 14;

const money = (cents: number): string => `${cents > 0 ? '+' : ''}${formatCents(cents)}`;

/**
 * Write the three review files, keeping every edit already in them:
 * config/payees.csv (payee names), migration/review/transfers.csv (the
 * transfer pairs) and migration/review/categories.csv (real categories for
 * Firefly's workarounds). With an Llm, new entries get suggestions.
 */
export async function writeReviewFiles(
  llm: Llm | undefined,
  { refresh = false }: { refresh?: boolean } = {},
): Promise<void> {
  const snapshot = readSnapshot();
  const config = loadMigrationConfig();
  const sources = collectSources(snapshot, config, loadAccountsConfig());
  const overrides = transferOverrides();
  const { pairs, reviewRows } = reviewScope(sources, config, overrides);

  writeTransferReviewFile(sources, config, pairs, overrides);
  const paired = new Set(pairs.flatMap((p) => [p.out.id, p.in.id]));
  const categoryRows = await writeCategoryReviewFile(
    sources,
    config,
    reviewRows,
    paired,
    llm,
    refresh,
  );
  // Payees last: their checks need the categories decided above.
  const decisions = new Map(categoryRows.map((row) => [row.id, row.decision]));
  await writePayeeReview(sources, config, llm, (payees) =>
    buildDataset(snapshot, config, sources, { byRow: decisions, transfers: overrides, payees }),
  );
  printSourceReport(sources);
}

/** Keep the reviewer's `link` column; new pairs start linked; pairs worth a look go first. */
function writeTransferReviewFile(
  sources: Sources,
  config: MigrationConfig,
  pairs: readonly TransferPair[],
  overrides: TransferOverrides,
): void {
  const previous = readTransferReview();
  const previousLinks = new Map(previous.map((row) => [`${row.out_id}|${row.in_id}`, row.link]));
  const cash = new Set(config.accounts.filter((a) => a.kind === 'cash').map((a) => a.name));
  const transfers = sources.firefly.filter((r) => r.fireflyCategory === config.transfersCategory);
  const paired = new Set(pairs.flatMap((p) => [p.out.id, p.in.id]));
  const rows: TransferReviewRow[] = pairs.map((p) => ({
    check: transferCheck(
      p,
      transfers,
      paired,
      (account) => cash.has(account),
      config.transferWindowDays,
    ),
    link: previousLinks.get(`${p.out.id}|${p.in.id}`) ?? 'yes',
    out_id: p.out.id,
    in_id: p.in.id,
    amount: formatCents(p.in.amount),
    out_date: p.out.date,
    out_account: p.out.account,
    out_description: p.out.description,
    in_date: p.in.date,
    in_account: p.in.account,
    in_description: p.in.description,
  }));
  rows.sort((a, b) => Number(!a.check) - Number(!b.check) || a.out_date.localeCompare(b.out_date));
  const unlinked = previous
    .filter((row) => overrides.unlinked.has(`${row.out_id}|${row.in_id}`))
    .map((row) => ({ ...row, check: '' }));
  writeTransferReview([...rows, ...unlinked]);
  console.log(
    `${TRANSFERS_REVIEW_PATH}: ${pairs.length} linked pairs ` +
      `(${rows.filter((r) => r.check).length} to check), ${unlinked.length} unlinked`,
  );
}

async function writePayeeReview(
  sources: Sources,
  config: MigrationConfig,
  llm: Llm | undefined,
  datasetWith: (payees: ReadonlyMap<string, string>) => Dataset,
): Promise<void> {
  const counts = new Map<string, { count: number; examples: Set<string> }>();
  for (const row of [...sources.firefly, ...sources.raw]) {
    if (row.openingBalance || row.transferTo) {
      continue;
    }
    const key = payeeKey(row.description);
    const entry = counts.get(key) ?? { count: 0, examples: new Set<string>() };
    entry.count += 1;
    if (entry.examples.size < 3) {
      entry.examples.add(row.description.trim());
    }
    counts.set(key, entry);
  }
  const previous = new Map(readPayees().map((row) => [row.key, row]));
  const rows: PayeeRow[] = [...counts]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, { count, examples }]) => ({
      key,
      payee: previous.get(key)?.payee ?? '',
      count: String(count),
      example: [...examples].join(' | '),
    }));
  // Keep keys the reviewer added that the history doesn't have (e.g. for the importer).
  for (const [key, row] of previous) {
    if (!counts.has(key)) {
      rows.push(row);
    }
  }
  const missing = rows.filter((row) => !row.payee.trim());
  if (llm && missing.length > 0) {
    for (let i = 0; i < missing.length; i += PAYEE_BATCH) {
      const batch = missing.slice(i, i + PAYEE_BATCH);
      console.error(`Naming payees ${i + 1}-${i + batch.length} of ${missing.length}…`);
      const answer = await llm.askJson(payeePrompt(batch));
      for (const row of batch) {
        row.payee = answer[row.key]?.trim() || titleCase(row.key);
      }
    }
  }
  // Use and rules come from the dataset these names produce: transfers show
  // an account instead of a payee, so keys only seen on transfers sink.
  const names = new Map(
    rows.flatMap((row) => (row.payee.trim() ? [[row.key, row.payee.trim()] as const] : [])),
  );
  const onBudget = new Set(config.accounts.filter((a) => !a.offBudget).map((a) => a.name));
  const review = payeeReview(datasetWith(names).transactions, onBudget);
  for (const row of rows) {
    const entry = review.get(row.key);
    row.count = String(entry?.count ?? 0);
    row.rule = entry?.rule ?? '';
    row.check =
      entry?.check ?? (counts.has(row.key) ? 'only on transfers: the name is unused' : '');
  }
  const rank = (row: PayeeRow) => (row.count === '0' ? 2 : row.check ? 0 : 1);
  rows.sort(
    (a, b) => rank(a) - rank(b) || Number(b.count) - Number(a.count) || a.key.localeCompare(b.key),
  );
  writePayees(rows);
  console.log(
    `${PAYEES_PATH}: ${rows.length} payee keys, ${rows.filter((r) => rank(r) === 0).length} to ` +
      `check, ${rows.filter((r) => !r.payee.trim()).length} unnamed`,
  );
}

function payeePrompt(rows: readonly PayeeRow[]): string {
  const lines = rows.map(
    (row) => `- ${JSON.stringify(row.key)} (${row.count}×, e.g. ${row.example})`,
  );
  return [
    'You are cleaning up payee names for a personal budgeting app. Each line is a normalized',
    'bank transaction description (the KEY), how many transactions use it, and examples of the',
    "bank's raw text. Give each KEY the short, clean name a person would want to see as the",
    'payee: the merchant, company or person (e.g. "AMAZON MKTPL" → "Amazon", "STARBUCKS" →',
    '"Starbucks", "CHASE CREDIT CRD-AUTOPAY" → "Chase Credit Card", "VENMO-CASHOUT" →',
    '"Venmo"). The name must fit every example of its key, so a key shared by several',
    'locations gets the name they have in common. Give keys for the same merchant the same',
    "name. Keep people's names, in title case. Never invent details the text doesn't contain.",
    '',
    'Respond with ONLY a JSON object mapping each KEY, exactly as given, to its name.',
    '',
    'Keys:',
    ...lines,
  ].join('\n');
}

async function writeCategoryReviewFile(
  sources: Sources,
  config: MigrationConfig,
  reviewRows: readonly SourceRow[],
  paired: ReadonlySet<string>,
  llm: Llm | undefined,
  refresh: boolean,
): Promise<CategoryReviewRow[]> {
  const previous = new Map(readCategoryReview().map((row) => [row.id, row]));
  const reviewRow = (row: SourceRow, suggestion: string, decision: string) => ({
    id: row.id,
    date: row.date,
    account: row.account,
    amount: formatCents(row.amount),
    description: row.description,
    notes: row.notes ?? '',
    firefly_category: row.fireflyCategory ?? '',
    suggestion,
    decision,
  });
  const rows: CategoryReviewRow[] = reviewRows.map((row) => {
    const before = previous.get(row.id);
    // Ask about a suggestion the reviewer hasn't overridden again with
    // --refresh, or when the row has new notes (e.g. from a Venmo statement).
    const again =
      before !== undefined &&
      before.decision === before.suggestion &&
      (refresh || before.notes !== (row.notes ?? ''));
    return again
      ? reviewRow(row, '', '')
      : reviewRow(row, before?.suggestion ?? '', before?.decision ?? '');
  });
  // Rows the reviewer added to recategorize any other transaction stay.
  const inScope = new Set(reviewRows.map((row) => row.id));
  for (const row of [...sources.firefly, ...sources.raw]) {
    const before = previous.get(row.id);
    if (
      before?.decision.trim() &&
      !inScope.has(row.id) &&
      !paired.has(row.id) &&
      !row.transferTo &&
      !row.openingBalance
    ) {
      rows.push(reviewRow(row, before.suggestion, before.decision));
    }
  }
  const categories = [
    ...config.categoryGroups.flatMap((g) => g.categories),
    ...config.incomeCategories,
  ];
  const targetAccounts = config.accounts.filter((a) => !a.firefly);
  const targets = targetAccounts.map((a) => a.name);
  const allowed = new Set([
    ...categories,
    ...targets.map((t) => `${TRANSFER_DECISION}${t}`),
    UNCATEGORIZED_DECISION,
  ]);
  const pending = rows.filter((row) => !row.suggestion && !row.decision);
  if (llm && pending.length > 0) {
    const byId = new Map(reviewRows.map((row) => [row.id, row]));
    for (let i = 0; i < pending.length; i += CATEGORY_BATCH) {
      const batch = pending.slice(i, i + CATEGORY_BATCH);
      console.error(`Suggesting categories ${i + 1}-${i + batch.length} of ${pending.length}…`);
      const prompt = categoryPrompt(
        batch.map((row) => byId.get(row.id) as SourceRow),
        sources,
        categories,
        targetAccounts,
      );
      const answer = await llm.askJson(prompt);
      for (const row of batch) {
        const choice = answer[row.id]?.trim() ?? '';
        if (allowed.has(choice)) {
          row.suggestion = choice;
          row.decision = choice;
        } else if (choice) {
          console.error(`  ignoring suggestion ${JSON.stringify(choice)} for ${row.id}`);
        }
      }
    }
  }
  // What needs a person first: no decision yet, then unconfirmed suggestions,
  // each biggest amount first; rows the reviewer decided go last.
  for (const row of rows) {
    row.review = reviewState(row);
  }
  rows.sort(
    (a, b) =>
      REVIEW_ORDER.indexOf(a.review ?? '') - REVIEW_ORDER.indexOf(b.review ?? '') ||
      Math.abs(parseCents(b.amount)) - Math.abs(parseCents(a.amount)) ||
      b.date.localeCompare(a.date),
  );
  writeCategoryReview(rows);
  const count = (state: string) => rows.filter((row) => row.review === state).length;
  console.log(
    `${CATEGORIES_REVIEW_PATH}: ${rows.length} rows, ${count('decide')} to decide, ` +
      `${count('check')} suggestions to check`,
  );
  return rows;
}

/** `decide`: no decision yet; `check`: an unconfirmed suggestion; blank: the reviewer decided. */
const REVIEW_ORDER = ['decide', 'check', ''];

function reviewState(row: CategoryReviewRow): string {
  if (!row.decision.trim() || row.decision === UNCATEGORIZED_DECISION) {
    return 'decide';
  }
  return row.decision === row.suggestion ? 'check' : '';
}

function categoryPrompt(
  rows: readonly SourceRow[],
  sources: Sources,
  categories: readonly string[],
  targets: readonly MigrationAccount[],
): string {
  const everything = [...sources.firefly, ...sources.raw];
  const line = (row: SourceRow): string => {
    const related = everything
      .filter(
        (other) =>
          other.id !== row.id &&
          Math.abs(other.amount) === Math.abs(row.amount) &&
          daysBetween(other.date, row.date) <= RELATED_DAYS,
      )
      .slice(0, 4)
      .map(
        (other) =>
          `${other.date} ${other.account} ${money(other.amount)} ${JSON.stringify(other.description)}` +
          ` (${other.fireflyCategory ?? 'uncategorized'})`,
      );
    return (
      `- id=${row.id} | date=${row.date} | account=${row.account} | amount=${money(row.amount)} | ` +
      `description=${JSON.stringify(row.description)} | notes=${JSON.stringify(row.notes ?? '')} | ` +
      `firefly_category=${row.fireflyCategory ?? 'none'}` +
      (related.length > 0 ? ` | same amount nearby: ${related.join('; ')}` : '')
    );
  };
  const hints = loadCategoryHints();
  return [
    'You are fixing categories in a personal budget that is moving from Firefly III to Actual',
    'Budget. Firefly could not budget money coming back, so the user filed reimbursements,',
    'refunds, purchases made for someone who paid them back, and moves to untracked accounts',
    'under "Transfers", and some large one-off purchases under "Income", to keep them out of',
    'their budgets. In Actual, a refund, or a payback for a shared purchase, gets the same',
    "expense category as the purchase (it then reduces that category's spending), unless the",
    'user hints below say otherwise; money moving to or from an investment or savings account',
    'is a transfer.',
    '',
    'For each transaction choose exactly one of:',
    ...categories.map((c) => `- ${c}`),
    ...targets.map(
      (t) =>
        `- ${TRANSFER_DECISION}${t.name}` +
        (t.aliases.length > 0
          ? ` (only when the description contains ${t.aliases.map((a) => JSON.stringify(a)).join(' or ')})`
          : ''),
    ),
    `- ${UNCATEGORIZED_DECISION} (when you can't tell; the user decides)`,
    '',
    "Use the notes (the user's own words) and transactions of the same amount nearby as",
    'evidence. Positive amounts are money coming in. Venmo is an app for paying people: a Venmo',
    'payment or cashout is spending, a reimbursement, or money for something sold, never a',
    'transfer. Small account-verification deposits and withdrawals ("Account Verify",',
    '"Acctverify", "Penny Test") cancel out: give them all the same income category. Moves to',
    'or from bank accounts that are not listed above (e.g. "Capital One (Account ****1234)",',
    `wire transfers) are ${UNCATEGORIZED_DECISION}, unless the user hints say otherwise.`,
    ...(hints ? ['', 'User hints:', hints] : []),
    '',
    'Respond with ONLY a JSON object mapping each id to its choice, spelled exactly as listed.',
    '',
    'Transactions:',
    ...rows.map(line),
  ].join('\n');
}

export function printSourceReport(sources: Sources): void {
  console.log(
    `Sources: ${sources.firefly.length} Firefly rows, ${sources.raw.length} rows from raw files, ` +
      `${sources.superseded.length} Firefly rows replaced by raw rows`,
  );
  for (const [reason, count] of sources.skipped) {
    console.log(`  skipped ${count}: ${reason}`);
  }
  if (sources.venmo.statements > 0) {
    console.log(
      `Venmo: ${sources.venmo.notes - sources.venmo.unmatched.length} of ${sources.venmo.notes} ` +
        `notes from ${sources.venmo.statements} statement(s) copied onto bank rows`,
    );
    for (const note of sources.venmo.unmatched) {
      console.log(
        `  no bank row for: ${note.date} ${money(note.amount).padStart(10)} ${note.note}`,
      );
    }
  }
  for (const check of sources.rawChecks) {
    console.log(
      `Raw file ${check.file} vs Firefly ${check.account}: ${check.compared} rows compared, ` +
        `${check.onlyInFile.length} only in the file, ${check.onlyInFirefly.length} only in Firefly`,
    );
    for (const row of check.onlyInFile) {
      console.log(
        `  only in file:    ${row.date} ${money(row.amount).padStart(10)} ${row.description}`,
      );
    }
    for (const row of check.onlyInFirefly) {
      console.log(
        `  only in Firefly: ${row.date} ${money(row.amount).padStart(10)} ${row.description}`,
      );
    }
  }
}
