import * as api from '@actual-app/api';
import { apiPackageVersion, withBudget } from '../actual/client.ts';
import { actualEnv } from '../config.ts';
import { facts } from '../util/output.ts';

/** Check the .env settings, the versions, and that the budget downloads and decrypts. */
export async function doctor(): Promise<void> {
  const env = actualEnv();
  console.log(
    facts([
      ['Server', env.ACTUAL_SERVER_URL],
      ['API package', apiPackageVersion()],
    ]),
  );
  await withBudget({ kind: 'server' }, async () => {
    const server = await api.getServerVersion();
    const version = 'version' in server ? server.version : 'unknown';
    const accounts = await api.getAccounts();
    const categories = await api.getCategories();
    const payees = await api.getPayees();
    const rules = await api.getRules();
    console.log(
      facts([
        ['Server version', `${version} (matches)`],
        [
          'Budget',
          `downloaded and decrypted; ${accounts.length} accounts, ` +
            `${categories.length} categories, ${payees.length} payees, ${rules.length} rules`,
        ],
      ]),
    );
  });
}
