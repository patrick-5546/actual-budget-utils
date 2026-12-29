import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { inBatches } from './batches.ts';

test('inBatches covers every item without exceeding the parallel limit', async () => {
  const batches: number[][] = [];
  let running = 0;
  let most = 0;
  await inBatches([1, 2, 3, 4, 5, 6, 7], { size: 2, parallel: 3 }, async (batch) => {
    batches.push(batch);
    running += 1;
    most = Math.max(most, running);
    await sleep(5);
    running -= 1;
  });
  assert.deepEqual(batches, [[1, 2], [3, 4], [5, 6], [7]]);
  assert.equal(most, 3);
});

test('inBatches starts no more batches after a failure', async () => {
  const started: number[] = [];
  await assert.rejects(
    inBatches([1, 2, 3, 4], { size: 1, parallel: 2 }, async ([n = 0]) => {
      started.push(n);
      await sleep(n * 5);
      throw new Error(`batch ${n}`);
    }),
    /batch 1/,
  );
  await sleep(20);
  assert.deepEqual(started, [1, 2]);
});
