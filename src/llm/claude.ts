import { execFile } from 'node:child_process';
import { z } from 'zod';
import type { Llm } from './llm.ts';

const TIMEOUT_MS = 180_000;
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
const ARGS = [
  '--print',
  '--output-format=json',
  // Only answer from the prompt: no tools, personal settings or saved session.
  '--tools=',
  '--safe-mode',
  '--strict-mcp-config',
  '--no-session-persistence',
  '--system-prompt=Answer with only the JSON object the user asks for.',
  '--effort=medium',
];

const Result = z.object({
  is_error: z.boolean(),
  result: z.string().default(''),
  total_cost_usd: z.number().default(0),
  usage: z.object({
    input_tokens: z.number(),
    cache_creation_input_tokens: z.number().default(0),
    cache_read_input_tokens: z.number().default(0),
    output_tokens: z.number(),
  }),
});

export interface ClaudeAnswer {
  text: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

/** Read what `claude --print --output-format=json` printed, throwing the error it reports. */
export function parseClaudeOutput(stdout: string): ClaudeAnswer {
  let result: z.infer<typeof Result>;
  try {
    result = Result.parse(JSON.parse(stdout));
  } catch {
    throw new Error(`Claude Code printed something unexpected: ${stdout.slice(0, 300)}`);
  }
  if (result.is_error || !result.result) {
    throw new Error(`Claude Code: ${result.result || 'no answer'}`);
  }
  const { usage } = result;
  return {
    text: result.result,
    inputTokens:
      usage.input_tokens + usage.cache_creation_input_tokens + usage.cache_read_input_tokens,
    outputTokens: usage.output_tokens,
    costUsd: result.total_cost_usd,
  };
}

/**
 * Claude through the Claude Code CLI's login (sign in with `claude auth login`
 * first). Each question is its own `claude` process.
 */
export class ClaudeLlm implements Llm {
  readonly name = 'Claude';
  readonly model: string;
  readonly #abort = new AbortController();
  #inputTokens = 0;
  #outputTokens = 0;
  #costUsd = 0;

  constructor(model = 'haiku') {
    this.model = model;
  }

  /** The CLI can't list models, but has an alias for the latest of each kind. */
  async listModels(): Promise<{ id: string; name: string }[]> {
    return ['haiku', 'sonnet', 'opus', 'fable'].map((id) => ({
      id,
      name: `The latest Claude ${id[0]?.toUpperCase()}${id.slice(1)}`,
    }));
  }

  async ask(prompt: string): Promise<string> {
    const answer = parseClaudeOutput(await this.#run(prompt));
    this.#inputTokens += answer.inputTokens;
    this.#outputTokens += answer.outputTokens;
    this.#costUsd += answer.costUsd;
    return answer.text;
  }

  #run(prompt: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = execFile(
        'claude',
        [...ARGS, `--model=${this.model}`],
        { timeout: TIMEOUT_MS, maxBuffer: MAX_OUTPUT_BYTES, signal: this.#abort.signal },
        (error, stdout, stderr) => {
          if (error?.code === 'ENOENT') {
            reject(new Error('The claude command was not found; install Claude Code first'));
          } else if (error?.killed) {
            reject(new Error(`Claude Code gave no answer in ${TIMEOUT_MS / 1000} seconds`));
          } else if (error && !stdout) {
            reject(new Error(`Claude Code failed: ${stderr.trim() || error.message}`));
          } else {
            // A failure that Claude Code reports itself is in its output.
            resolve(stdout);
          }
        },
      );
      // If it exits without reading the prompt, the callback above says why.
      child.stdin?.on('error', () => {});
      child.stdin?.end(prompt);
    });
  }

  usageSummary(): string | undefined {
    if (this.#inputTokens === 0) {
      return undefined;
    }
    return (
      `Claude (${this.model}): ${this.#inputTokens.toLocaleString()} input and ` +
      `${this.#outputTokens.toLocaleString()} output tokens; ` +
      `$${this.#costUsd.toFixed(4)} at API prices`
    );
  }

  /** End any question still running, e.g. after another one failed. */
  async stop(): Promise<void> {
    this.#abort.abort();
  }
}
