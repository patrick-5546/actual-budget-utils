import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { MIGRATION_DIR } from '../config.ts';

/** The migration's frozen copy of the Firefly III data, so every step after export is offline. */
export const SNAPSHOT_PATH = join(MIGRATION_DIR, 'firefly', 'snapshot.json');

const Account = z.object({
  id: z.string(),
  name: z.string(),
  type: z.string(),
  role: z.string().nullable(),
  currency: z.string().nullable(),
  active: z.boolean(),
  currentBalance: z.string().nullable(),
});
export type FireflyAccount = z.infer<typeof Account>;

const Split = z.object({
  groupId: z.string(),
  journalId: z.string(),
  type: z.string(),
  date: z.string(),
  bookDate: z.string().nullable(),
  amount: z.string(),
  currency: z.string(),
  description: z.string(),
  sourceId: z.string().nullable(),
  sourceName: z.string().nullable(),
  destinationId: z.string().nullable(),
  destinationName: z.string().nullable(),
  category: z.string().nullable(),
  budget: z.string().nullable(),
  notes: z.string().nullable(),
  externalId: z.string().nullable(),
  tags: z.array(z.string()),
});
export type FireflySplit = z.infer<typeof Split>;

const BudgetLimit = z.object({ start: z.string(), end: z.string(), amount: z.string() });
const Budget = z.object({
  id: z.string(),
  name: z.string(),
  limits: z.array(BudgetLimit.extend({ currency: z.string().nullable() })),
});
export type FireflyBudget = z.infer<typeof Budget>;

const RulePart = z.object({ type: z.string(), value: z.string().nullable(), active: z.boolean() });
const Rule = z.object({
  group: z.string(),
  title: z.string(),
  active: z.boolean(),
  strict: z.boolean(),
  stopProcessing: z.boolean(),
  triggers: z.array(RulePart),
  actions: z.array(RulePart),
});
export type FireflyRule = z.infer<typeof Rule>;

const Snapshot = z.object({
  exportedAt: z.string(),
  fireflyVersion: z.string(),
  accounts: z.array(Account),
  splits: z.array(Split),
  categories: z.array(z.string()),
  budgets: z.array(Budget),
  rules: z.array(Rule),
});
export type FireflySnapshot = z.infer<typeof Snapshot>;

export function writeSnapshot(snapshot: FireflySnapshot): void {
  mkdirSync(dirname(SNAPSHOT_PATH), { recursive: true, mode: 0o700 });
  writeFileSync(SNAPSHOT_PATH, `${JSON.stringify(Snapshot.parse(snapshot), null, 1)}\n`, {
    mode: 0o600,
  });
}

export function readSnapshot(): FireflySnapshot {
  let text: string;
  try {
    text = readFileSync(SNAPSHOT_PATH, 'utf8');
  } catch {
    throw new Error(`${SNAPSHOT_PATH} not found; run \`firefly export\` first`);
  }
  return Snapshot.parse(JSON.parse(text));
}
