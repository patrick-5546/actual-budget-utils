import assert from 'node:assert/strict';
import { test } from 'node:test';
import { monthsWithoutInterest } from './interest.ts';

test('finished months without interest, across a year end', () => {
  assert.deepEqual(monthsWithoutInterest('2026-10', '2027-02', new Set(['2026-10', '2026-12'])), [
    '2026-11',
    '2027-01',
  ]);
  assert.deepEqual(monthsWithoutInterest('2026-12', '2026-12', new Set()), []);
});
