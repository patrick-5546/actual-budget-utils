import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyVenmoNotes, isVenmoStatement, parseVenmoStatement, venmoBankNotes } from './venmo.ts';

const STATEMENT = [
  'Account Statement - (@someone) ,,,,,,,,,,,,,,,,,,,,,',
  'Account Activity,,,,,,,,,,,,,,,,,,,,,',
  ',ID,Datetime,Type,Status,Note,From,To,Amount (total),Amount (tip),Amount (tax),Amount (fee),' +
    'Tax Rate,Tax Exempt,Funding Source,Destination,Beginning Balance,Ending Balance,' +
    'Statement Period Venmo Fees,Terminal Location,Year to Date Venmo Fees,Disclaimer',
  ',,,,,,,,,,,,,,,,$0.00,,,,,',
  ',1,2026-09-01T18:00:00,Payment,Complete,September rent,Me Self,Room Mate,"- $1,234.56",,0,,0,,' +
    'Bank Checking *1234,,,,,Venmo,,',
  ',2,2026-09-23T10:00:00,Payment,Complete,Concert ticket,Pat Pal,Me Self,+ $27.00,,0,,0,,,' +
    'Venmo balance,,,,Venmo,,',
  ',3,2026-09-23T11:00:00,Payment,Complete,Gas,Sam Pal,Me Self,+ $8.00,,0,,0,,,Venmo balance,,,,Venmo,,',
  ',4,2026-09-23T12:00:00,Standard Transfer,Issued,,,,- $35.00,,0,,0,,,Bank *1234,,,,,,',
  ',5,2026-09-25T12:00:00,Payment,Canceled,Oops,Me Self,Pat Pal,- $5.00,,0,,0,,Bank *1234,,,,,,,',
  ',,,,,,,,,,,,,,,,,$0.00,,,,',
].join('\n');

test('reads a Venmo statement and skips canceled rows', () => {
  assert.equal(isVenmoStatement(STATEMENT), true);
  assert.equal(isVenmoStatement('Transaction date,Description,Type,Amount\n'), false);
  const rows = parseVenmoStatement(STATEMENT);
  assert.deepEqual(
    rows.map((r) => [r.date, r.type, r.amount]),
    [
      ['2026-09-01', 'Payment', -123456],
      ['2026-09-23', 'Payment', 2700],
      ['2026-09-23', 'Payment', 800],
      ['2026-09-23', 'Standard Transfer', -3500],
    ],
  );
});

test('bank notes: bank-funded payments, and cashouts described by what was received', () => {
  assert.deepEqual(venmoBankNotes(parseVenmoStatement(STATEMENT)), [
    { date: '2026-09-01', amount: -123456, note: 'Venmo to Room Mate: September rent' },
    {
      date: '2026-09-23',
      amount: 3500,
      note: 'Venmo from Pat Pal: Concert ticket; from Sam Pal: Gas',
    },
  ]);
});

test("bank notes: a cashout of one payment's exact amount is that payment, across statements", () => {
  const row = (date: string, type: string, amount: number, from: string, note: string) => ({
    id: `${date} ${amount}`,
    date,
    type,
    note,
    from,
    to: from ? 'Me Self' : '',
    amount,
    fundingSource: '',
  });
  const october = [
    row('2025-10-31', 'Payment', 5167, 'Pat Pal', 'Gas thanks!'),
    row('2025-10-31', 'Payment', 6706, 'Pat Pal', 'Road trip gas'),
  ];
  const november = [
    row('2025-11-02', 'Payment', 1000, 'Sam Pal', 'Snacks'),
    row('2025-11-04', 'Standard Transfer', -6706, '', ''),
    row('2025-11-04', 'Standard Transfer', -5167, '', ''),
    row('2025-11-05', 'Payment', 500, 'Sam Pal', 'Coffee'),
    row('2025-11-06', 'Standard Transfer', -1500, '', ''),
  ];
  // The second October download overlaps the first.
  const notes = venmoBankNotes([...october, ...november, ...october]);
  assert.deepEqual(
    notes.map((n) => [n.amount, n.note]),
    [
      [6706, 'Venmo from Pat Pal: Road trip gas'],
      [5167, 'Venmo from Pat Pal: Gas thanks!'],
      [1500, 'Venmo from Sam Pal: Snacks; from Sam Pal: Coffee'],
    ],
  );
});

test('notes go onto the nearest matching Venmo bank row, once each', () => {
  const rows = [
    { date: '2026-09-02', amount: -123456, description: 'Venmo - Payment', notes: null },
    { date: '2026-09-24', amount: 3500, description: 'Venmo - Cashout', notes: 'mine' },
    { date: '2026-09-24', amount: 3500, description: 'Payroll', notes: null },
    { date: '2026-09-28', amount: 700, description: 'Venmo - Cashout', notes: null },
  ];
  const counts = applyVenmoNotes(rows, [
    ...venmoBankNotes(parseVenmoStatement(STATEMENT)),
    { date: '2026-01-01', amount: 123, note: 'Venmo cashout' },
  ]);
  assert.equal(rows[0]?.notes, 'Venmo to Room Mate: September rent');
  assert.equal(rows[1]?.notes, 'mine | Venmo from Pat Pal: Concert ticket; from Sam Pal: Gas');
  assert.equal(rows[2]?.notes, null);
  assert.deepEqual(counts, { noted: 2, total: 3 });
});
