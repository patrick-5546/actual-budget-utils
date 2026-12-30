import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import * as api from '@actual-app/api';
import { actualEnv, CACHE_DIR } from '../config.ts';
import { postponeUpload } from './upload.ts';

/** Where the budget is cached. */
const SERVER_CACHE_DIR = join(CACHE_DIR, 'server');

/** The installed @actual-app/api version, which must equal the server's. */
export function apiPackageVersion(): string {
  const require = createRequire(import.meta.url);
  const packageJson = join(dirname(require.resolve('@actual-app/api')), '..', 'package.json');
  const { version } = JSON.parse(readFileSync(packageJson, 'utf8')) as { version: string };
  return version;
}

/** Refuse to touch the budget when the server and the API package differ. */
export async function assertMatchingVersions(): Promise<string> {
  const server = await api.getServerVersion();
  if ('error' in server) {
    throw new Error(`Couldn't read the Actual server version: ${String(server.error)}`);
  }
  const local = apiPackageVersion();
  if (server.version !== local) {
    throw new Error(
      `The server runs Actual ${server.version} but @actual-app/api is ${local}; ` +
        'upgrade them together (npm install --save-exact @actual-app/api@<server version>)',
    );
  }
  return server.version;
}

function privateDir(path: string): string {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  return path;
}

/**
 * Open the budget, run `fn`, then sync and always shut down. The budget is the
 * one in `ACTUAL_SYNC_ID`, logged in with the budget-scoped API key and
 * decrypted with `ACTUAL_KEY`.
 */
export async function withBudget<T>(fn: () => Promise<T>): Promise<T> {
  const env = actualEnv();
  postponeUpload(privateDir(SERVER_CACHE_DIR));
  await api.init({
    serverURL: env.ACTUAL_SERVER_URL,
    sessionToken: env.ACTUAL_API,
    dataDir: SERVER_CACHE_DIR,
    verbose: false,
  });
  try {
    await assertMatchingVersions();
    await api.downloadBudget(
      env.ACTUAL_SYNC_ID,
      env.ACTUAL_KEY ? { password: env.ACTUAL_KEY } : undefined,
    );
    const result = await fn();
    await api.sync();
    return result;
  } finally {
    await api.shutdown();
  }
}
