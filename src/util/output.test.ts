import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stripVTControlCharacters } from 'node:util';
import { countCell, countLines, facts, styled, table } from './output.ts';

const lines = (text: string): string[] => stripVTControlCharacters(text).split('\n');

test('table aligns columns, dashes zeros and rules off the total', () => {
  const text = table(
    [{ title: 'Account' }, { title: 'New', align: 'right' }],
    [
      ['Checking', countCell(12, 'bold')],
      ['Café', countCell(0)],
    ],
    ['Total', '12'],
  );
  assert.deepEqual(lines(text), [
    '  Account   New',
    '  Checking   12',
    '  Café        –',
    '  ─────────────',
    '  Total      12',
  ]);
});

test('table cuts long cells and leaves no trailing spaces', () => {
  const text = table(
    [{ title: 'Payee', max: 6 }, { title: 'Category' }],
    [
      ['Groceries Inc', styled('no guess', 'yellow')],
      ['Shop', ''],
    ],
  );
  assert.deepEqual(lines(text), ['  Payee   Category', '  Groce…  no guess', '  Shop']);
});

test('facts lists several values under one label and leaves out empty ones', () => {
  const text = facts([
    [
      'Left out',
      countLines(
        new Map([
          ['before', 462],
          ['after', 5],
        ]),
      ),
    ],
    ['Nothing', []],
    ['Note', 'text'],
  ]);
  assert.deepEqual(lines(text), [
    '  Left out        462 before',
    '                    5 after',
    '  Note            text',
  ]);
});
