import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readImport } from './import.ts';
import { Llm } from './llm/llm.ts';
import { guessPayees, unnamedPayees } from './payee-guesses.ts';

/** An LLM that answers by payee key, reading the prompt as a real one would. */
const answering = (byKey: Record<string, string>) => {
  const prompts: string[] = [];
  const llm = new Llm({
    name: 'Test',
    defaultModel: 'small',
    ask: async (prompt) => {
      prompts.push(prompt);
      const answer: Record<string, string> = {};
      for (const [, id = '', key = ''] of prompt.matchAll(/^- id=(\d+) \| key="([^"]*)"/gm)) {
        const name = byKey[key];
        if (name !== undefined) {
          answer[id] = name;
        }
      }
      return { text: JSON.stringify(answer), inputTokens: 1, outputTokens: 1 };
    },
  });
  return { prompts, llm };
};

const payee = (key: string) => ({ key, descriptions: [`${key} #1`] });
const report = () => {};

test('unnamedPayees groups descriptions by key, without named payees and transfers', () => {
  const chase = [
    'Transaction Date,Post Date,Description,Category,Type,Amount,Memo',
    ...['SHOP #1', 'SHOP #2', 'SHOP #2', 'SHOP #3', 'SHOP #4', 'CAR WASH', 'CAFE'].map(
      (d) => `06/01/2026,06/02/2026,${d},X,Sale,-2.00,`,
    ),
  ].join('\n');
  const ready = readImport([{ name: 'Chase1234_Activity.csv', text: chase }], {
    config: { accounts: { 'chase:1234': 'Card' }, categories: {}, statementInterest: {} },
    payees: new Map([['CAR WASH', 'Sparkle']]),
  });
  assert.deepEqual(unnamedPayees(ready), [
    { key: 'SHOP', descriptions: ['SHOP #1', 'SHOP #2', 'SHOP #3'] },
    { key: 'CAFE', descriptions: ['CAFE'] },
  ]);
  for (const [, rows] of ready.accounts) {
    for (const pending of rows) {
      pending.transferTo = 'Elsewhere';
    }
  }
  assert.deepEqual(unnamedPayees(ready), []);
});

test('guesses put existing names first and unclear payees last', async () => {
  const { prompts, llm } = answering({
    'WC*VSO': '',
    ZOO: 'City  Zoo ',
    'CITY ZOO SHOP': 'CITY ZOO',
    WHOLEFDS: 'whole foods',
  });
  const guesses = await guessPayees(
    ['WC*VSO', 'ZOO', 'CITY ZOO SHOP', 'WHOLEFDS', 'NO ANSWER'].map(payee),
    llm,
    { existing: ['Whole Foods'], report },
  );
  assert.deepEqual(
    guesses.map((g) => [g.key, g.payee, g.status]),
    [
      ['WHOLEFDS', 'Whole Foods', 'existing'],
      ['CITY ZOO SHOP', 'City Zoo', 'new'],
      ['ZOO', 'City Zoo', 'new'],
      ['WC*VSO', '', 'unclear'],
    ],
  );
  assert.equal(guesses[0]?.description, 'WHOLEFDS #1');
  assert.equal(prompts.length, 1);
  assert.match(prompts[0] ?? '', /^- Whole Foods$/m);
});

test('many payees are asked about in groups that know the names before them', async () => {
  const keys = Array.from({ length: 201 }, (_, i) => `SHOP ${'X'.repeat(i + 1)}`);
  const { prompts, llm } = answering(Object.fromEntries(keys.map((key) => [key, `N ${key}`])));
  assert.equal((await guessPayees(keys.map(payee), llm, { existing: [], report })).length, 201);
  assert.equal(prompts.length, 2);
  assert.doesNotMatch(prompts[0] ?? '', /^- N SHOP X$/m);
  assert.match(prompts[1] ?? '', /^- N SHOP X$/m);
});
