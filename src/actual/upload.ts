import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Keep the API from uploading the whole budget file, which it tries on opening
 * a cached budget last uploaded a week ago or more. The server refuses that
 * from a budget-scoped API key, and the API then drops the key, so every later
 * sync fails with "unknown problem opening". Changes don't need the upload:
 * they reach the server by syncing.
 *
 * Remove this once @actual-app/api has the fix for
 * https://github.com/actualbudget/actual/issues/10062.
 */
export function postponeUpload(dataDir: string, today = new Date()): void {
  for (const budget of readdirSync(dataDir)) {
    const path = join(dataDir, budget, 'metadata.json');
    if (!existsSync(path)) {
      continue;
    }
    const metadata = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    metadata.lastUploaded = today.toISOString().slice(0, 10);
    // Renamed into place, so an interrupted write can't leave half a file.
    writeFileSync(`${path}.tmp`, JSON.stringify(metadata));
    renameSync(`${path}.tmp`, path);
  }
}
