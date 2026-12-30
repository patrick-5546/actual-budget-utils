import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { addPayees, payeeKey, payeeMap, titleCase } from './payees.ts';

test('payeeKey drops store numbers, codes and what follows them', () => {
  assert.equal(payeeKey('STARBUCKS #123 SEATTLE WA'), 'STARBUCKS');
  assert.equal(payeeKey('STARBUCKS #456 BELLEVUE WA'), 'STARBUCKS');
  assert.equal(payeeKey('AMAZON MKTPL*AB12C3DE4'), 'AMAZON MKTPL');
  assert.equal(payeeKey('LYFT   *2 RIDES 08-11'), 'LYFT');
  assert.equal(payeeKey('SAFEWAY FUEL2932 SEATTLE WA'), 'SAFEWAY');
  assert.equal(payeeKey('Venmo-Payment-1046616693517'), 'VENMO-PAYMENT');
  assert.equal(payeeKey('Capital One-Acctverify-LD0C8F68B16648E'), 'CAPITAL ONE-ACCTVERIFY');
  assert.equal(payeeKey('DD *DOORDASH SHAKESHAC'), 'DD *DOORDASH SHAKESHAC');
  assert.equal(payeeKey('Puget Sound Energy'), 'PUGET SOUND ENERGY');
  assert.equal(payeeKey('VAIL SKI PASS &amp; RC'), 'VAIL SKI PASS & RC');
  assert.equal(payeeKey('7-ELEVEN 12345'), '7-ELEVEN');
});

test('titleCase', () => {
  assert.equal(titleCase('PUGET SOUND ENERGY INC'), 'Puget Sound Energy Inc');
  assert.equal(titleCase('venmo-payment'), 'Venmo-Payment');
});

test('addPayees adds rows at the top, fills in blank names and leaves the rest as it is', () => {
  const folder = mkdtempSync(join(tmpdir(), 'actual-utils-test-'));
  try {
    const add = (path: string, ...keys: string[]) =>
      addPayees(
        keys.map((key) => ({ key, payee: `${key}, Inc`, check: 'guess', example: `"${key}" #1` })),
        path,
      );
    const fresh = join(folder, 'fresh.csv');
    assert.equal(add(fresh, 'A'), 1);
    assert.equal(
      readFileSync(fresh, 'utf8'),
      'check,key,payee,example\nguess,A,"A, Inc","""A"" #1"\n',
    );

    // Other columns, Windows line endings, a blank name, and a link to the real file.
    const old = 'KEEP,"as, is",, x \r\n\r\n"TWO\r\nLINES",x,,\r\n';
    const file = join(folder, 'file.csv');
    const link = join(folder, 'link.csv');
    writeFileSync(file, `key,payee,rule,check\r\nBLANK, ,,\r\n${old}STILL,,,`);
    symlinkSync(file, link);
    const unclear = { key: 'STILL', payee: '', check: 'needs a name', example: '' };
    assert.equal(add(link, 'BLANK', 'B', 'KEEP'), 2);
    assert.equal(add(link, 'B') + addPayees([unclear], link), 0);
    assert.equal(
      readFileSync(file, 'utf8'),
      `key,payee,rule,check\r\nBLANK,"BLANK, Inc",,guess\r\nB,"B, Inc",,guess\r\n${old}STILL,,,`,
    );
    assert.deepEqual([...payeeMap(link).keys()], ['BLANK', 'B', 'KEEP', 'TWO\r\nLINES']);
  } finally {
    rmSync(folder, { recursive: true });
  }
});
