import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { postponeUpload } from './upload.ts';

test('postponeUpload only changes the upload date of cached budgets', () => {
  const dir = mkdtempSync(join(tmpdir(), 'upload-test-'));
  try {
    postponeUpload(dir);
    const budget = join(dir, 'budget');
    mkdirSync(budget);
    mkdirSync(join(dir, 'not-a-budget'));
    const metadata = { id: 'budget', lastUploaded: '2026-01-01', lastSyncedTimestamp: 'x' };
    writeFileSync(join(budget, 'metadata.json'), JSON.stringify(metadata));
    postponeUpload(dir, new Date('2026-02-03T12:00:00Z'));
    assert.deepEqual(JSON.parse(readFileSync(join(budget, 'metadata.json'), 'utf8')), {
      ...metadata,
      lastUploaded: '2026-02-03',
    });
    assert.deepEqual(readdirSync(budget), ['metadata.json']);
  } finally {
    rmSync(dir, { recursive: true });
  }
});
