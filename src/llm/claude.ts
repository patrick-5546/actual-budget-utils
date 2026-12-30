import { z } from 'zod';
import { runCommand } from './command.ts';
import type { Answer, Provider } from './llm.ts';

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
  total_cost_usd: z.number().optional(),
  usage: z.object({
    input_tokens: z.number(),
    cache_creation_input_tokens: z.number().default(0),
    cache_read_input_tokens: z.number().default(0),
    output_tokens: z.number(),
  }),
});

/** Read what `claude --print --output-format=json` printed, throwing the error it reports. */
export function parseClaudeOutput(stdout: string): Answer {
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

/** Claude through the Claude Code CLI's login (sign in with `claude auth login` first). */
export const claude: Provider = {
  name: 'Claude',
  defaultModel: 'haiku',
  async ask(prompt, { model, signal }) {
    const { stdout, stderr } = await runCommand('claude', [...ARGS, `--model=${model}`], {
      input: prompt,
      signal,
    });
    return parseClaudeOutput(stdout || stderr);
  },
};
