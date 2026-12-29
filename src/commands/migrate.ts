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
import { facts, print } from '../util/output.ts';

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
  print(
    'Dataset',
    facts([
      [
        'Transactions',
        `${dataset.transactions.length} in ${dataset.accounts.length} accounts, ` +
          `${dataset.pairs.length} transfer pairs from Firefly`,
      ],
      ['Budget amounts', String(dataset.budgets.length)],
      ['Rules', String(rules.length)],
      ['Reviewed rows', `${dataset.reviewRows.length}, ${dataset.undecided.length} undecided`],
      ['Notes', notes],
    ]),
  );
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
      print(`Building the local budget "${name}"…`);
      await api.runImport(name, () => loadDataset(dataset, rules, log));
      const ok = await verifyBudget(dataset, sources, config);
      const id = (await api.getBudgets()).find((b) => b.name === name)?.id;
      print(`Local budget id: ${id} (re-check with: migrate verify --local ${id})`);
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
    print('Loading into the server budget…');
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
