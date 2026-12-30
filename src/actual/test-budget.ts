import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as api from '@actual-app/api';

/**
 * For tests: run `fn` with a new budget open that only exists in a temporary
 * folder, with the given on-budget accounts, and categories in one group.
 */
export async function withTestBudget(
  names: { accounts: readonly string[]; categories: readonly string[] },
  fn: (ids: { accounts: Map<string, string>; categories: Map<string, string> }) => Promise<void>,
): Promise<void> {
  const dataDir = await mkdtemp(join(tmpdir(), 'actual-utils-test-'));
  try {
    await api.init({ dataDir, verbose: false });
    try {
      const accounts = new Map<string, string>();
      const categories = new Map<string, string>();
      await api.runImport('Test', async () => {
        for (const name of names.accounts) {
          accounts.set(name, await api.createAccount({ name }, 0));
        }
        const group_id = await api.createCategoryGroup({ name: 'Test' });
        for (const name of names.categories) {
          categories.set(name, await api.createCategory({ name, group_id }));
        }
      });
      await fn({ accounts, categories });
    } finally {
      await api.shutdown();
    }
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
}
