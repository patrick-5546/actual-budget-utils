import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Llm } from './llm.ts';

const answering = (text: string, costUsd?: number): Llm =>
  new Llm({
    name: 'Test',
    defaultModel: 'small',
    ask: async () => ({ text, inputTokens: 1000, outputTokens: 5, costUsd }),
  });

test('askJson accepts a JSON object of strings, with or without fences', async () => {
  assert.deepEqual(await answering('{"a":"Groceries"}').askJson(''), { a: 'Groceries' });
  assert.deepEqual(await answering('```json\n{"a":""}\n```').askJson(''), { a: '' });
});

test('askJson refuses anything else', async () => {
  await assert.rejects(answering('Sure! Groceries').askJson(''), /Test's answer wasn't a JSON/);
  await assert.rejects(answering('{"a":1}').askJson(''), /Test's answer wasn't a JSON/);
});

test('usageSummary adds up the questions', async () => {
  const llm = answering('{}', 0.01);
  assert.equal(llm.usageSummary(), undefined);
  await llm.askJson('');
  await llm.askJson('');
  assert.equal(llm.usageSummary(), 'Test (small): 2,000 input and 10 output tokens, worth $0.0200');
  const unknown = answering('{}');
  await unknown.askJson('');
  assert.match(unknown.usageSummary() ?? '', /cost unavailable/);
});
