import { spawn } from 'node:child_process';

const TIMEOUT_MS = 180_000;

export interface CommandResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/**
 * Run an LLM's command with `input` on its standard input, which keeps the
 * prompt out of the process list. Settles only once the command has ended, even
 * when `signal` or the time limit stops it.
 */
export function runCommand(
  command: string,
  args: readonly string[],
  options: { input: string; signal: AbortSignal; cwd?: string; env?: Record<string, string> },
): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: { ...process.env, ...options.env },
      signal: AbortSignal.any([options.signal, timeout]),
    });
    let stdout = '';
    let stderr = '';
    let failure: Error | undefined;
    child.stdout.setEncoding('utf8').on('data', (text: string) => {
      stdout += text;
    });
    child.stderr.setEncoding('utf8').on('data', (text: string) => {
      stderr += text;
    });
    child.on('error', (error: NodeJS.ErrnoException) => {
      failure = timeout.aborted
        ? new Error(`${command} gave no answer in ${TIMEOUT_MS / 1000} seconds`)
        : error;
      if (child.pid === undefined) {
        reject(
          error.code === 'ENOENT'
            ? new Error(`The ${command} command was not found; install it first`)
            : failure,
        );
      }
    });
    child.on('close', (code) => (failure ? reject(failure) : resolve({ code, stdout, stderr })));
    // If it exits without reading the prompt, its output says why.
    child.stdin.on('error', () => {});
    child.stdin.end(options.input);
  });
}
