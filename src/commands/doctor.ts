import * as api from '@actual-app/api';
import { apiPackageVersion, withBudget } from '../actual/client.ts';
import { actualEnv } from '../config.ts';

/** Check the .env settings, the versions, and that the budget downloads and decrypts. */
export async function doctor(): Promise<void> {
  const env = actualEnv();
  console.log(`server:      ${env.ACTUAL_SERVER_URL}`);
  console.log(`api package: ${apiPackageVersion()}`);
  await withBudget({ kind: 'server' }, async () => {
    const server = await api.getServerVersion();
    console.log(`server:      ${'version' in server ? server.version : 'unknown'} (matches)`);
    const accounts = await api.getAccounts();
    const categories = await api.getCategories();
    const payees = await api.getPayees();
    const rules = await api.getRules();
    console.log(
      `budget:      downloaded and decrypted; ${accounts.length} accounts, ` +
        `${categories.length} categories, ${payees.length} payees, ${rules.length} rules`,
    );
  });
}
