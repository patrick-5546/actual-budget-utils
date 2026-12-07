import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { z } from 'zod';
import { CONFIG_DIR, REPO_ROOT } from '../config.ts';

export const MIGRATION_CONFIG_PATH = join(CONFIG_DIR, 'migration.json');

const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const MigrationAccount = z.object({
  /** The Actual account name. */
  name: z.string().min(1),
  /** The Firefly III asset account it replaces; omit for an account new in Actual. */
  firefly: z.string().optional(),
  /** Actual account group (shown in the sidebar). */
  group: z.string().min(1),
  /** Only money leaving a cash account can be half of a transfer pair. */
  kind: z.enum(['cash', 'card', 'investment']),
  offBudget: z.boolean().default(false),
  closed: z.boolean().default(false),
  /** Text that names this account in other accounts' descriptions (helps the LLM). */
  aliases: z.array(z.string()).default([]),
});
export type MigrationAccount = z.infer<typeof MigrationAccount>;

const MigrationConfig = z.object({
  /** The last day of Firefly data that the migration copies. */
  cutoff: IsoDate,
  /** Most days between the two halves of a transfer pair. */
  transferWindowDays: z.number().int().positive().default(7),
  /** Firefly asset accounts that aren't listed (e.g. foreign-currency ones) are skipped. */
  accounts: z.array(MigrationAccount).min(1),
  /** Expense category groups, in order. Firefly categories must appear here or in incomeCategories. */
  categoryGroups: z.array(z.object({ name: z.string(), categories: z.array(z.string()) })),
  /** Categories in Actual's income group. */
  incomeCategories: z.array(z.string()),
  /**
   * Firefly categories that become several Actual ones, by payee name, e.g.
   * {"Income": {"Employer": "Salary", "*": "Other Income"}}; `*` is every
   * other payee. Firefly's rules that set them give way to payee rules.
   */
  categoryByPayee: z
    .record(z.string(), z.record(z.string(), z.string()))
    .refine((map) => Object.values(map).every((byPayee) => '*' in byPayee), {
      message: 'every categoryByPayee entry needs a "*" category for the other payees',
    })
    .default({}),
  /** Group for categories that only appear in the review CSV's decisions. */
  newCategoryGroup: z.string().default('One-off'),
  /** The Firefly category used for transfers and pass-through workarounds. */
  transfersCategory: z.string().default('Transfers'),
  /** Firefly categories whose withdrawals were workarounds that need a real category. */
  reviewWithdrawalCategories: z.array(z.string()).default(['Income']),
  /** Category for money moving from the budget to an off-budget account (investing). */
  offBudgetOutflowCategory: z.string().default('Investing'),
  /** Category for money arriving from an off-budget account. */
  offBudgetInflowCategory: z.string().default('Income'),
  /**
   * Actual's budget type. `envelope` assigns every dollar to a category and
   * carries what's left in one forward; `tracking` makes each month's budget
   * a spending target, and only rolloverCategories carry a balance forward.
   */
  budgetType: z.enum(['envelope', 'tracking']).default('envelope'),
  /**
   * Categories whose balance, negative too, carries over month to month,
   * e.g. Reimbursable: costs you front for someone who pays you back show as
   * a negative balance until the money arrives.
   */
  rolloverCategories: z.array(z.string()).default([]),
  /**
   * The month (YYYY-MM) from which every category with budget amounts also
   * carries its balance forward, so quiet months build up room for annual
   * bills; before it, each month starts from zero, as in Firefly.
   */
  rolloverFrom: z
    .string()
    .regex(/^\d{4}-\d{2}$/)
    .optional(),
  /** Bank CSVs (relative to the repo) that backfill moves Firefly never had. */
  rawFiles: z.array(z.string()).default([]),
  /** Venmo statements (files or folders) whose notes describe the bank's Venmo rows. */
  venmoStatements: z.array(z.string()).default([]),
});
export type MigrationConfig = z.infer<typeof MigrationConfig>;

export function loadMigrationConfig(): MigrationConfig {
  if (!existsSync(MIGRATION_CONFIG_PATH)) {
    throw new Error(
      `${MIGRATION_CONFIG_PATH} not found; copy config/migration.example.json and fill it in`,
    );
  }
  const config = MigrationConfig.parse(JSON.parse(readFileSync(MIGRATION_CONFIG_PATH, 'utf8')));
  config.rawFiles = config.rawFiles.map((file) =>
    isAbsolute(file) ? file : join(REPO_ROOT, file),
  );
  return config;
}
