import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import * as api from '@actual-app/api';
import { withTestBudget } from '../actual/test-budget.ts';
import { Llm } from '../llm/llm.ts';
import type { GuiContext, ImportOutcome, NewPayees, Preview } from './import-api.ts';
import { createGui } from './server.ts';

const CONFIG = {
  accounts: { 'chase:1234': 'Card' },
  categories: {},
  statementInterest: { Card: 'Interest' },
};
const FILES = [
  {
    name: 'Chase1234_Activity.csv',
    text: [
      'Transaction Date,Post Date,Description,Category,Type,Amount,Memo',
      '06/04/2026,06/07/2026,WASHCO #12,Automotive,Sale,-2.00,',
      '06/10/2026,06/11/2026,WC*VSO,Shopping,Sale,-30.00,',
    ].join('\n'),
  },
];

const llm = (answer: string) =>
  new Llm({
    name: 'Test',
    defaultModel: 'small',
    ask: async () => ({ text: answer, inputTokens: 1, outputTokens: 1 }),
  });

/** Run `fn` with the page served, and a function that calls it as the page does. */
async function withGui(
  context: Partial<GuiContext>,
  fn: (
    call: <T>(name: string, body: object) => Promise<T & { error?: string }>,
    port: number,
  ) => Promise<void>,
): Promise<void> {
  const server = createGui({
    withBudget: (task) => task(),
    withLlm: (task) => task(llm('{}')),
    loadConfig: () => CONFIG,
    ...context,
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  const origin = `http://127.0.0.1:${port}`;
  try {
    await fn(async (name, body) => {
      const response = await fetch(`${origin}/api/${name}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: origin },
        body: JSON.stringify(body),
      });
      return response.json() as Promise<never>;
    }, port);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

test('new payees are named, then the files previewed, imported and given interest', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'actual-utils-test-'));
  const payeesPath = join(folder, 'payees.csv');
  try {
    await withTestBudget(
      { accounts: ['Card'], categories: ['Interest'] },
      async ({ accounts, categories }) => {
        const context = {
          payeesPath,
          withLlm: <T>(task: (llm: Llm) => Promise<T>) =>
            task(llm('{"1": "Sparkle Car Wash", "2": ""}')),
        };
        await withGui(context, async (call) => {
          const { payees, names, problem } = await call<NewPayees>('payees', { files: FILES });
          assert.deepEqual(
            payees.map((p) => [p.key, p.payee, p.fallback, p.status]),
            [
              ['WASHCO', 'Sparkle Car Wash', 'Washco', 'new'],
              ['WC*VSO', '', 'Wc*vso', 'unclear'],
            ],
          );
          assert.deepEqual([names, problem], [[], undefined]);

          const reviewed = payees.map(({ key, payee, description }) => ({
            key,
            payee: payee && ` ${payee}  2 `,
            example: description,
          }));
          const chosen = { files: FILES, names: reviewed };
          assert.deepEqual((await call<NewPayees>('payees', chosen)).payees, []);

          const preview = await call<Preview>('preview', { ...chosen, since: '2026-06-05' });
          assert.equal(preview.accounts[0]?.rows.length, 1);
          const { version, accounts: planned } = await call<Preview>('preview', chosen);
          assert.deepEqual(
            planned[0]?.rows.map((r) => r.payee),
            ['Sparkle Car Wash 2', 'Wc*vso'],
          );

          // Something else imports a row before the page does.
          const card = accounts.get('Card') as string;
          const [id] = await api
            .addTransactions(card, [{ date: '2026-06-10', amount: -3000, payee_name: 'Shop' }])
            .then(() => api.getTransactions(card, '2026-01-01', '2026-12-31'))
            .then((rows) => rows.map((t) => t.id));
          const stale = await call<ImportOutcome>('import', { ...chosen, version });
          assert.ok('changed' in stale);
          assert.deepEqual(
            stale.changed.accounts[0]?.rows.map((r) => r.status),
            ['new', 'matched'],
          );
          assert.equal((await api.getTransactions(card, '2026-01-01', '2026-12-31')).length, 1);
          assert.equal(existsSync(payeesPath), false, 'nothing is saved before importing');

          const done = await call<ImportOutcome>('import', {
            ...chosen,
            version: stale.changed.version,
          });
          assert.ok('imported' in done);
          assert.equal(
            await readFile(payeesPath, 'utf8'),
            'check,key,payee,example\n' +
              ',WASHCO,Sparkle Car Wash 2,WASHCO #12\n,WC*VSO,Wc*vso,WC*VSO\n',
          );
          const rows = await api.getTransactions(card, '2026-01-01', '2026-12-31');
          assert.equal(rows.length, 2);
          assert.ok(rows.some((t) => t.id === id && t.imported_payee === 'WC*VSO'));
          assert.equal(done.interest[0]?.account, 'Card');
          assert.equal(done.interest[0]?.months[0], '2026-06');

          const june = { account: 'Card', month: '2026-06', amount: '$1.50' };
          assert.deepEqual(await call('interest', june), { date: '2026-06-30', balance: -3050 });
          assert.match((await call('interest', june)).error ?? '', /already has interest/);
          const saved = await api.getTransactions(card, '2026-06-30', '2026-06-30');
          assert.deepEqual(
            saved.map((t) => t.category),
            [categories.get('Interest')],
          );
        });
      },
    );
  } finally {
    await rm(folder, { recursive: true });
  }
});

test("the budget's names show even when the LLM fails, and errors reach the page", async () => {
  const payeesPath = join(tmpdir(), 'actual-utils-test-missing', 'payees.csv');
  const failing = {
    payeesPath,
    withLlm: () => Promise.reject(new Error('not signed in')),
  };
  await withTestBudget({ accounts: ['Card'], categories: ['Interest'] }, async ({ accounts }) => {
    const past = { date: '2026-05-01', amount: -200, payee_name: 'Sparkle' };
    await api.addTransactions(accounts.get('Card') as string, [
      { ...past, imported_payee: 'WASHCO #3' },
    ]);
    await withGui(failing, async (call) => {
      const { payees, names, problem } = await call<NewPayees>('payees', { files: FILES });
      assert.equal(problem, 'not signed in');
      assert.deepEqual(
        payees.map((p) => [p.key, p.payee, p.status]),
        [
          ['WASHCO', 'Sparkle', 'past'],
          ['WC*VSO', '', 'unclear'],
        ],
      );
      assert.deepEqual(names, ['Sparkle']);

      // A payee renamed in Actual keeps matching, before the preview and after it.
      const reviewed = payees.map(({ key, payee, description, status }) => ({
        key,
        payee,
        example: description,
        past: status === 'past',
      }));
      const chosen = { files: FILES, names: reviewed };
      const rename = async (from: string, name: string) => {
        const payee = (await api.getPayees()).find((p) => p.name === from);
        await api.updatePayee(payee?.id as string, { name });
      };
      await rename('Sparkle', 'Sparkle Wash');
      const preview = await call<Preview>('preview', chosen);
      assert.equal(preview.accounts[0]?.rows[0]?.payee, 'Sparkle Wash');
      assert.deepEqual(preview.past, [{ key: 'WASHCO', payee: 'Sparkle Wash' }]);
      await rename('Sparkle Wash', 'Shiny');
      const stale = await call<ImportOutcome>('import', { ...chosen, version: preview.version });
      assert.ok('changed' in stale);
      assert.equal(stale.changed.accounts[0]?.rows[0]?.payee, 'Shiny');

      const other = [{ name: 'Chase9999_Activity.csv', text: FILES[0]?.text }];
      assert.match(
        (await call('preview', { files: other })).error ?? '',
        /add these account keys to config\/accounts\.json: chase:9999/,
      );
    });
  });
});

test('budget jobs run one at a time, even after one fails', async () => {
  let open = 0;
  let most = 0;
  const withBudget = async (): Promise<never> => {
    most = Math.max(most, ++open);
    await new Promise((resolve) => setTimeout(resolve, 5));
    open -= 1;
    throw new Error('offline');
  };
  const payeesPath = join(tmpdir(), 'actual-utils-test-missing', 'payees.csv');
  await withGui({ withBudget, payeesPath }, async (call) => {
    const answers = await Promise.all([1, 2, 3].map(() => call('preview', { files: FILES })));
    assert.deepEqual(
      answers.map((a) => a.error),
      ['offline', 'offline', 'offline'],
    );
    assert.equal(most, 1);
  });
});

test('only the page itself gets an answer', async () => {
  await withGui({}, async (_call, port) => {
    const status = (method: string, path: string, headers: Record<string, string>, body = '') =>
      new Promise<number | undefined>((resolve, reject) => {
        request({ host: '127.0.0.1', port, method, path, headers }, (response) => {
          response.resume();
          resolve(response.statusCode);
        })
          .on('error', reject)
          .end(body);
      });
    const host = `127.0.0.1:${port}`;
    const page = {
      Host: host,
      Origin: `http://${host}`,
      'Content-Type': 'application/json',
      'Content-Length': '2',
    };
    assert.equal(await status('GET', '/', { Host: host }), 200);
    assert.equal(await status('GET', '/', { Host: `localhost:${port}` }), 200);
    assert.equal(await status('GET', '/', { Host: 'evil.example' }), 403);
    assert.equal(await status('GET', '/../server.ts', { Host: host }), 404);
    assert.equal(await status('GET', '/api/preview', { Host: host }), 404);

    assert.equal(await status('POST', '/api/preview', page, '{}'), 400);
    assert.equal(await status('POST', '/api/preview', page, '{,'), 400);
    assert.equal(await status('POST', '/api/toString', page, '{}'), 404);
    const { Origin: _origin, ...noOrigin } = page;
    assert.equal(await status('POST', '/api/preview', noOrigin, '{}'), 403);
    for (const Origin of ['http://evil.example', 'null', `http://127.0.0.1:${port + 1}`]) {
      assert.equal(await status('POST', '/api/preview', { ...page, Origin }, '{}'), 403);
    }
    const form = { ...page, 'Content-Type': 'text/plain' };
    assert.equal(await status('POST', '/api/preview', form, '{}'), 415);
    assert.equal(
      await status('POST', '/api/preview', { ...page, 'Content-Length': '99999999' }),
      413,
    );
  });
});
