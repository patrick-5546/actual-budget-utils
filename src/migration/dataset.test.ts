import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FireflySnapshot } from '../firefly/snapshot.ts';
import type { MigrationConfig } from './config.ts';
import { buildDataset } from './dataset.ts';
import type { SourceRow } from './pairing.ts';
import type { Sources } from './sources.ts';

const config: MigrationConfig = {
  cutoff: '2026-09-30',
  transferWindowDays: 7,
  accounts: [
    { name: 'Cash', group: 'Cash', kind: 'cash', offBudget: false, closed: false, aliases: [] },
  ],
  categoryGroups: [{ name: 'Lifestyle', categories: ['Shopping'] }],
  incomeCategories: ['Salary', 'Other Income'],
  categoryByPayee: { Income: { Employer: 'Salary', '*': 'Other Income' } },
  newCategoryGroup: 'One-off',
  transfersCategory: 'Transfers',
  reviewWithdrawalCategories: ['Income'],
  offBudgetOutflowCategory: 'Investing',
  offBudgetInflowCategory: 'Other Income',
  budgetType: 'envelope',
  rolloverCategories: [],
  rawFiles: [],
  venmoStatements: [],
};

const row = (id: string, description: string, fireflyCategory: string | null): SourceRow => ({
  id,
  source: 'firefly',
  account: 'Cash',
  date: '2026-01-02',
  amount: 10000,
  description,
  notes: null,
  fireflyCategory,
  importedId: null,
});

const sources: Sources = {
  firefly: [
    row('ff:1', 'EMPLOYER PAYROLL', 'Income'),
    row('ff:2', 'MARKETPLACE SALE', 'Income'),
    row('ff:3', 'MATTRESS PAYBACK', 'Income'),
    row('ff:4', 'GROCERY STORE', 'Shopping'),
  ],
  raw: [],
  superseded: [],
  skipped: new Map(),
  rawChecks: [],
  venmo: { statements: 0, notes: 0, unmatched: [] },
};

test('history categories split by payee, and a decision overrides any row', () => {
  const dataset = buildDataset({ budgets: [] } as unknown as FireflySnapshot, config, sources, {
    byRow: new Map([['ff:3', 'Shopping']]),
    transfers: { unlinked: new Set(), linked: new Set() },
    payees: new Map([['EMPLOYER PAYROLL', 'Employer']]),
  });
  const categories = new Map(dataset.transactions.map((t) => [t.sourceId, t.category]));
  assert.deepEqual(Object.fromEntries(categories), {
    'ff:1': 'Salary',
    'ff:2': 'Other Income',
    'ff:3': 'Shopping',
    'ff:4': 'Shopping',
  });
  assert.deepEqual(dataset.addedCategories, []);
});

test('a split decision becomes parts that add up to the row', () => {
  const build = (decision: string) =>
    buildDataset({ budgets: [] } as unknown as FireflySnapshot, config, sources, {
      byRow: new Map([['ff:3', decision]]),
      transfers: { unlinked: new Set(), linked: new Set() },
      payees: new Map(),
    });
  const split = build('Shopping 60; Other Income 40.00').transactions.find(
    (t) => t.sourceId === 'ff:3',
  );
  assert.equal(split?.category, null);
  assert.deepEqual(split?.splits, [
    { amount: 6000, category: 'Shopping' },
    { amount: 4000, category: 'Other Income' },
  ]);
  assert.throws(() => build('Shopping 60; Other Income 30'), /adds up to 90\.00, not 100\.00/);
});
