import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

export const REPO_ROOT = join(import.meta.dirname, '..');
export const CONFIG_DIR = join(REPO_ROOT, 'config');
/** Local copies of the budget, decrypted: gitignored and private (0700). */
export const CACHE_DIR = join(REPO_ROOT, '.cache');
export const ACCOUNTS_CONFIG_PATH = join(CONFIG_DIR, 'accounts.json');
export const CATEGORY_HINTS_PATH = join(CONFIG_DIR, 'category_hints.md');

let envLoaded = false;

function loadEnv(): void {
  if (envLoaded) {
    return;
  }
  const path = join(REPO_ROOT, '.env');
  if (existsSync(path)) {
    process.loadEnvFile(path);
  }
  envLoaded = true;
}

function parseEnv<T extends z.ZodObject>(schema: T, purpose: string): z.infer<T> {
  loadEnv();
  const result = schema.safeParse(process.env);
  if (!result.success) {
    const keys = [...new Set(result.error.issues.map((issue) => String(issue.path[0])))];
    throw new Error(
      `Missing or invalid ${keys.join(', ')} in .env (needed for ${purpose}); see .env.example`,
    );
  }
  return result.data;
}

const ActualEnv = z.object({
  ACTUAL_SERVER_URL: z.url(),
  ACTUAL_API: z.string().min(1),
  ACTUAL_KEY: z.string().optional(),
  ACTUAL_SYNC_ID: z.string().min(1),
});
export type ActualEnv = z.infer<typeof ActualEnv>;

export function actualEnv(): ActualEnv {
  return parseEnv(ActualEnv, 'the Actual server');
}

export const LLM_PROVIDERS = ['claude', 'copilot'] as const;
export type LlmProvider = (typeof LLM_PROVIDERS)[number];

/**
 * The LLM to use: `override`, or the one `LLM` in .env picks. It always loads
 * .env, whose CLAUDE_CONFIG_DIR decides which account Claude Code uses.
 */
export function llmProvider(override?: LlmProvider): LlmProvider {
  loadEnv();
  return (
    override ??
    parseEnv(z.object({ LLM: z.enum(LLM_PROVIDERS).default('copilot') }), 'guess-categories').LLM
  );
}

/**
 * `config/accounts.json` maps each bank file's account key to an Actual
 * account name. Keys are `<bank>` for banks with one account, or
 * `<bank>:<id>` where the id comes from the file (card digits, Wealthfront
 * account name); see `config/accounts.example.json`.
 */
const AccountsConfig = z.object({
  accounts: z.record(z.string(), z.string().min(1)),
  /**
   * Account keys whose rows always get one category, whatever the rules say,
   * e.g. an authorized user's card whose charges are all gifts.
   */
  categories: z.record(z.string(), z.string().min(1)).default({}),
  /**
   * Accounts whose interest only their monthly statement shows (e.g. PayPal
   * Savings), and the category for it.
   */
  statementInterest: z.record(z.string(), z.string().min(1)).default({}),
});
export type AccountsConfig = z.infer<typeof AccountsConfig>;

export function loadAccountsConfig(): AccountsConfig {
  if (!existsSync(ACCOUNTS_CONFIG_PATH)) {
    throw new Error(
      `${ACCOUNTS_CONFIG_PATH} not found; copy config/accounts.example.json and fill it in`,
    );
  }
  return AccountsConfig.parse(JSON.parse(readFileSync(ACCOUNTS_CONFIG_PATH, 'utf8')));
}

/** The optional free-form categorization hints for the LLM commands. */
export function loadCategoryHints(): string | undefined {
  if (!existsSync(CATEGORY_HINTS_PATH)) {
    return undefined;
  }
  return readFileSync(CATEGORY_HINTS_PATH, 'utf8').trim() || undefined;
}
