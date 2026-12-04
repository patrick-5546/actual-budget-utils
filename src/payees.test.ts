import assert from 'node:assert/strict';
import { test } from 'node:test';
import { payeeKey, titleCase } from './payees.ts';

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
