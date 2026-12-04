import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseCsv } from '../util/csv.ts';
import { importedIds, parseBankFile } from './banks.ts';

const parse = (fileName: string, text: string) => parseBankFile(fileName, parseCsv(text));

test('Chase: signed amounts, card digits from the file name', () => {
  const file = parse(
    'Chase1234_Activity_20260101.CSV',
    'Transaction Date,Post Date,Description,Category,Type,Amount,Memo\n' +
      '06/12/2026,06/12/2026,AUTOMATIC PAYMENT - THANK,,Payment,123.45,\n' +
      '06/04/2026,06/07/2026,CAR WASH,Automotive,Sale,-2.00,\n',
  );
  assert.equal(file.bank, 'chase');
  assert.deepEqual(file.rows, [
    {
      accountKey: 'chase:1234',
      date: '2026-06-12',
      amount: 12345,
      payee: 'AUTOMATIC PAYMENT - THANK',
    },
    { accountKey: 'chase:1234', date: '2026-06-04', amount: -200, payee: 'CAR WASH' },
  ]);
  assert.throws(
    () =>
      parse('activity.csv', 'Transaction Date,Post Date,Description,Category,Type,Amount,Memo\n'),
    /Chase<last 4 digits>/,
  );
});

test('Capital One: Debit is a charge and Credit a payment, card from Card No.', () => {
  const file = parse(
    '2026-07-18_transaction_download.csv',
    'Transaction Date,Posted Date,Card No.,Description,Category,Debit,Credit\n' +
      '2026-06-21,2026-06-23,1111,DESSERT,Dining,31.42,\n' +
      '2026-06-20,2026-06-22,2222,PAYMENT,Payment,,100.00\n',
  );
  assert.deepEqual(
    file.rows.map((r) => [r.accountKey, r.amount]),
    [
      ['capitalone:1111', -3142],
      ['capitalone:2222', 10000],
    ],
  );
});

test('Citi: Credit is already negative, pending rows wait', () => {
  const file = parse(
    'Year to date (8).CSV',
    'Status,Date,Description,Debit,Credit,Member Name\n' +
      'Cleared,5/29/2026,HOTEL,412.30,,A PERSON\n' +
      'Cleared,5/30/2026,PAYMENT,,-500.00,A PERSON\n' +
      'Pending,5/31/2026,METRO,2.75,,A PERSON\n',
  );
  assert.deepEqual(
    file.rows.map((r) => [r.date, r.amount]),
    [
      ['2026-05-29', -41230],
      ['2026-05-30', 50000],
    ],
  );
  assert.equal(file.skipped['pending (imported once it clears)'], 1);
  assert.throws(
    () =>
      parse(
        'Year to date.CSV',
        'Status,Date,Description,Debit,Credit,Member Name\nCleared,5/29/2026,X,1.00,-1.00,A\n',
      ),
    /both Debit/,
  );
});

test('Bilt: positive charges flip, Excel-resaved dates are refused', () => {
  const header =
    'Transaction Date,Posted Date,Description,Amount,Card Last 4,Name on Card,Raw Merchant Name\n';
  const file = parse(
    'transactions-2026-07-18.csv',
    `${header}2026-06-29,2026-06-30,Utility Co,64.20,3333,A PERSON,UTILITY CO INC\n` +
      '2026-06-30,2026-06-30,Payment,-200.00,3333,A PERSON,PAYMENT\n',
  );
  assert.deepEqual(
    file.rows.map((r) => [r.accountKey, r.amount, r.payee]),
    [
      ['bilt', -6420, 'Utility Co'],
      ['bilt', 20000, 'Payment'],
    ],
  );
  assert.throws(
    () => parse('transactions.csv', `${header}6/29/2026,6/30/2026,X,1,3333,A,X\n`),
    /download it again/,
  );
});

test('BMO: signed billing amount and merchant', () => {
  const file = parse(
    'transactions_123.csv',
    'ACCOUNT TYPE,TRANSACTION DATE,POSTING DATE,BILLING AMOUNT,MERCHANT,MERCHANT CITY,' +
      'MERCHANT ZIP,REFERENCE NUMBER,DEBIT/CREDIT FLAG,SIMCC CODE,TRANSACTION CATEGORY,' +
      'TRANSACTION CATEGORY DESCRIPTION\n' +
      'CREDIT CARD,5/10/2026,5/10/2026,-45.67,GAS STATION WA,CITY,,1,Debit,5542,,\n',
  );
  assert.deepEqual(file.rows, [
    { accountKey: 'bmo', date: '2026-05-10', amount: -4567, payee: 'GAS STATION WA' },
  ]);
});

test('Wealthfront: account from the file name, Transfer rows name the other side', () => {
  const file = parse(
    'Individual Cash Account - All-time.csv',
    'Transaction date,Description,Type,Amount\n' +
      '8/19/2026,Automated Bond Portfolio,Transfer,5000.25\n' +
      '5/13/2026,Emergency fund,Transfer,-1500.75\n' +
      '5/1/2026,Employer payroll,Deposit,1000.00\n',
  );
  assert.deepEqual(
    file.rows.map((r) => [r.accountKey, r.amount, r.transferTo]),
    [
      ['wealthfront:Individual Cash Account', 500025, 'wealthfront:Automated Bond Portfolio'],
      ['wealthfront:Individual Cash Account', -150075, 'wealthfront:Emergency fund'],
      ['wealthfront:Individual Cash Account', 100000, undefined],
    ],
  );
});

const PAYPAL_HEADER =
  '"Date","Time","TimeZone","Name","Type","Status","Currency","Amount","Fees","Total",' +
  '"Exchange Rate","Receipt ID","Balance","Transaction ID","Item Title"\n';
const paypalRow = (
  date: string,
  name: string,
  type: string,
  status: string,
  total: string,
  balance: string,
  id: string,
  currency = 'USD',
) =>
  `"${date}","10:00","PST","${name}","${type}","${status}","${currency}","${total}","0.00","${total}","","","${balance}","${id}",""\n`;

test('PayPal: balance check, holds dropped, Savings moves, ids and opening balance', () => {
  const file = parse(
    'Download (7).CSV',
    PAYPAL_HEADER +
      paypalRow(
        '6/12/2026',
        '',
        'Bank Deposit to PP Account ',
        'Pending',
        '100.00',
        '150.00',
        'A1',
      ) +
      paypalRow(
        '6/13/2026',
        'Shop',
        'Account Hold for Open Authorization',
        'Pending',
        '-20.00',
        '130.00',
        'A2',
      ) +
      paypalRow(
        '6/13/2026',
        'Shop',
        'Reversal of General Account Hold',
        'Completed',
        '20.00',
        '150.00',
        'A3',
      ) +
      paypalRow(
        '6/14/2026',
        'Shop',
        'General PayPal Debit Card Transaction',
        'Completed',
        '-20.00',
        '130.00',
        'A4',
      ) +
      paypalRow(
        '6/15/2026',
        '',
        'General GI/Open wallet Transaction',
        'Completed',
        '-30.00',
        '100.00',
        'A5',
      ),
  );
  assert.equal(file.openingBalance, 5000);
  assert.deepEqual(
    file.rows.map((r) => [r.payee, r.amount, r.bankId, r.transferTo]),
    [
      ['Bank Deposit to PP Account', 10000, 'A1', undefined],
      ['Shop', -2000, 'A4', undefined],
      ['General GI/Open wallet Transaction', -3000, 'A5', 'paypal:savings'],
    ],
  );
  assert.equal(file.skipped['card hold or hold reversal'], 2);
});

test('PayPal: refuses a report that does not reconcile and non-USD rows', () => {
  assert.throws(
    () =>
      parse(
        'Download.CSV',
        PAYPAL_HEADER +
          paypalRow('6/12/2026', 'A', 'Payment', 'Completed', '-1.00', '10.00', 'B1') +
          paypalRow('6/13/2026', 'A', 'Payment', 'Completed', '-1.00', '5.00', 'B2'),
      ),
    /Balance affecting/,
  );
  assert.throws(
    () =>
      parse(
        'Download.CSV',
        PAYPAL_HEADER + paypalRow('6/12/2026', 'A', 'Payment', 'Completed', '-1', '1', 'C1', 'CAD'),
      ),
    /only USD/,
  );
});

test('importedIds are stable per row and tell identical same-day rows apart', () => {
  const row = { accountKey: 'citi', date: '2026-08-12', amount: -375, payee: 'METRA' };
  const first = importedIds([row, row, { ...row, bankId: 'X9' }]);
  const second = importedIds([row, row]);
  assert.equal(first[0], second[0]);
  assert.equal(first[1], second[1]);
  assert.notEqual(first[0], first[1]);
  assert.equal(first[2], 'X9');
});

test('unknown headers are rejected', () => {
  assert.throws(() => parse('x.csv', 'a,b\n1,2\n'), /no bank export/);
});
