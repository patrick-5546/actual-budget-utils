import assert from 'node:assert/strict';
import { test } from 'node:test';
import { askJson, type Llm } from './llm.ts';

const answering = (answer: string): Llm => ({
  name: 'Test',
  model: 'test',
  listModels: async () => [],
  ask: async () => answer,
  usageSummary: () => undefined,
  stop: async () => {},
});

test('askJson accepts a JSON object of strings, with or without fences', async () => {
  assert.deepEqual(await askJson(answering('{"a":"Groceries"}'), ''), { a: 'Groceries' });
  assert.deepEqual(await askJson(answering('```json\n{"a":""}\n```'), ''), { a: '' });
});

test('askJson refuses anything else', async () => {
  await assert.rejects(askJson(answering('Sure! Groceries'), ''), /Test's answer wasn't a JSON/);
  await assert.rejects(askJson(answering('{"a":1}'), ''), /Test's answer wasn't a JSON/);
});
