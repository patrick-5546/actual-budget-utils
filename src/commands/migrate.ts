import * as api from '@actual-app/api';
import { initLocal, withBudget } from '../actual/client.ts';
import { loadAccountsConfig } from '../config.ts';
import { readSnapshot } from '../firefly/snapshot.ts';
import { withLlm } from '../llm/copilot.ts';
import { loadMigrationConfig } from '../migration/config.ts';
import { buildDataset } from '../migration/dataset.ts';
import { applyBudgets, budgetIsEmpty, loadDataset } from '../migration/load.ts';
import { readCategoryReview, transferOverrides } from '../migration/review.ts';
import { buildRules } from '../migration/rules.ts';
import { collectSources } from '../migration/sources.ts';
import { printSourceReport, writeReviewFiles } from '../migration/suggest.ts';
import { verifyBudget } from '../migration/verify.ts';
import { payeeMap } from '../payees.ts';

export async function migrateSuggest(options: {
  model: string;
  llm: boolean;
  refresh?: boolean;
}): Promise<void> {
  const refresh = Boolean(options.refresh);
  if (options.llm) {
    await withLlm(options.model, (llm) => writeReviewFiles(llm, { refresh }));
  } else {
    await writeReviewFiles(undefined, { refresh });
  }
}

function prepare() {
  const snapshot = readSnapshot();
  const config = loadMigrationConfig();
  const sources = collectSources(snapshot, config, loadAccountsConfig());
  const dataset = buildDataset(snapshot, config, sources, {
    byRow: new Map(readCategoryReview().map((row) => [row.id, row.decision])),
    transfers: transferOverrides(),
    payees: payeeMap(),
  });
  const { rules, notes } = buildRules(snapshot, config, dataset);
  console.log(
    `Dataset: ${dataset.transactions.length} transactions in ${dataset.accounts.length} accounts, ` +
      `${dataset.pairs.length} transfer pairs from Firefly, ${dataset.budgets.length} budget amounts, ` +
      `${rules.length} rules; ${dataset.reviewRows.length} reviewed rows, ` +
      `${dataset.undecided.length} undecided`,
  );
  for (const note of notes) {
    console.log(`  note: ${note}`);
  }
  return { config, sources, dataset, rules };
}

export async function migrateBuild(options: {
  local?: boolean;
  server?: boolean;
  name?: string;
  yes?: boolean;
}): Promise<void> {
  if (Boolean(options.local) === Boolean(options.server)) {
    throw new Error('Pass exactly one of --local (a rehearsal) or --server (the real budget)');
  }
  const { config, sources, dataset, rules } = prepare();
  printSourceReport(sources);
  const log = (message: string) => console.log(`  ${message}`);

  if (options.local) {
    const name = options.name ?? `Migration rehearsal ${new Date().toISOString().slice(0, 16)}`;
    await initLocal();
    try {
      console.log(`Building the local budget "${name}"…`);
      await api.runImport(name, () => loadDataset(dataset, rules, log));
      const ok = await verifyBudget(dataset, sources, config);
      const id = (await api.getBudgets()).find((b) => b.name === name)?.id;
      console.log(`\nLocal budget id: ${id} (re-check with: migrate verify --local ${id})`);
      process.exitCode = ok ? 0 : 1;
    } finally {
      await api.shutdown();
    }
    return;
  }

  if (dataset.undecided.length > 0) {
    throw new Error(
      `${dataset.undecided.length} reviewed rows have no decision; fill in migration/review/categories.csv first`,
    );
  }
  if (!options.yes) {
    throw new Error('This writes the history into the real budget; add --yes to go ahead');
  }
  await withBudget({ kind: 'server' }, async () => {
    if (!(await budgetIsEmpty())) {
      throw new Error(
        'The budget already has accounts; the migration only loads into an empty budget',
      );
    }
    console.log('Loading into the server budget…');
    await loadDataset(dataset, rules, log);
    const ok = await verifyBudget(dataset, sources, config);
    process.exitCode = ok ? 0 : 1;
  });
}

export async function migrateVerify(options: { local?: string }): Promise<void> {
  const { config, sources, dataset } = prepare();
  const target = options.local
    ? ({ kind: 'local', budgetId: options.local } as const)
    : ({ kind: 'server' } as const);
  const ok = await withBudget(target, () => verifyBudget(dataset, sources, config));
  process.exitCode = ok ? 0 : 1;
}

export async function migrateBudgets(options: { local?: string }): Promise<void> {
  const { dataset } = prepare();
  const target = options.local
    ? ({ kind: 'local', budgetId: options.local } as const)
    : ({ kind: 'server' } as const);
  await withBudget(target, () => applyBudgets(dataset, (message) => console.log(`  ${message}`)));
}
