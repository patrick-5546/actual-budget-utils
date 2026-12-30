import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runCommand } from './command.ts';

const signal = new AbortController().signal;

test('runCommand passes the input and returns the output and exit code', async () => {
  const script =
    "process.stdin.pipe(process.stdout); process.stderr.write('e'); process.exitCode = 3";
  const result = await runCommand(process.execPath, ['-e', script], { input: 'hé', signal });
  assert.deepEqual(result, { code: 3, stdout: 'hé', stderr: 'e' });
});

test('runCommand says when the command is missing', async () => {
  await assert.rejects(
    runCommand('no-such-command-here', [], { input: '', signal }),
    /no-such-command-here command was not found/,
  );
});

test('runCommand stops the command when aborted', async () => {
  const abort = new AbortController();
  const running = runCommand(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], {
    input: '',
    signal: abort.signal,
  });
  abort.abort();
  await assert.rejects(running, { name: 'AbortError' });
});
