import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatCents, parseCents } from './money.ts';

test('parseCents handles bank and Firefly formats', () => {
  assert.equal(parseCents('12.34'), 1234);
  assert.equal(parseCents('-12.5'), -1250);
  assert.equal(parseCents('1,234.56'), 123456);
  assert.equal(parseCents('$3.00'), 300);
  assert.equal(parseCents('(4.00)'), -400);
  assert.equal(parseCents('12.500000000000'), 1250);
  assert.equal(parseCents('-0.00'), 0);
  assert.equal(parseCents('.5'), 50);
  assert.equal(parseCents('7'), 700);
});

test('parseCents rounds half away from zero at the cent', () => {
  assert.equal(parseCents('0.005'), 1);
  assert.equal(parseCents('-0.005'), -1);
  assert.equal(parseCents('0.0049'), 0);
});

test('parseCents rejects text that is not an amount', () => {
  assert.throws(() => parseCents(''));
  assert.throws(() => parseCents('abc'));
  assert.throws(() => parseCents('1.2.3'));
});

test('formatCents', () => {
  assert.equal(formatCents(-1234), '-12.34');
  assert.equal(formatCents(5), '0.05');
  assert.equal(formatCents(100000), '1000.00');
});
