import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseClaudeOutput } from './claude.ts';

const usage = {
  input_tokens: 2,
  cache_creation_input_tokens: 700,
  cache_read_input_tokens: 50,
  output_tokens: 20,
};

test('parseClaudeOutput returns the answer and counts cached input', () => {
  const stdout = JSON.stringify({
    is_error: false,
    result: '{"a":"Groceries"}',
    total_cost_usd: 0.01,
    usage,
  });
  assert.deepEqual(parseClaudeOutput(stdout), {
    text: '{"a":"Groceries"}',
    inputTokens: 752,
    outputTokens: 20,
    costUsd: 0.01,
  });
});

test('parseClaudeOutput throws the error Claude Code reports', () => {
  const stdout = JSON.stringify({ is_error: true, result: 'Not logged in', usage });
  assert.throws(() => parseClaudeOutput(stdout), /Claude Code: Not logged in/);
  assert.throws(() => parseClaudeOutput('oops'), /something unexpected: oops/);
});
