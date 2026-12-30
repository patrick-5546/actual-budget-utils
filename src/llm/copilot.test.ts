import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseCopilotOutput } from './copilot.ts';

const events = (...all: object[]): string => all.map((e) => JSON.stringify(e)).join('\n');

test('parseCopilotOutput returns the last answer', () => {
  const stdout = events(
    { type: 'session.start', data: { version: 1 } },
    { type: 'assistant.message', data: { content: '{"a":"Groceries"}' } },
    { type: 'result', exitCode: 0 },
  );
  assert.equal(parseCopilotOutput(stdout, ''), '{"a":"Groceries"}');
});

test('parseCopilotOutput throws the error Copilot reports', () => {
  const stdout = events({ type: 'session.error', data: { message: 'No such model' } });
  assert.throws(() => parseCopilotOutput(stdout, ''), /Copilot: No such model/);
  assert.throws(() => parseCopilotOutput('', 'Not signed in\n'), /Copilot: Not signed in$/);
  assert.throws(() => parseCopilotOutput('oops', ''), /something unexpected: oops/);
});
