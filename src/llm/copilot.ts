import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { runCommand } from './command.ts';
import type { Provider } from './llm.ts';

const NANO_AIU_PER_AI_CREDIT = 1_000_000_000;
const USD_PER_AI_CREDIT = 0.01;

const ARGS = [
  '--output-format=json',
  '--stream=off',
  // No tools. The `=` matters: without it, the option leaves every tool on.
  '--available-tools=',
  '--disable-builtin-mcps',
  '--no-auto-update',
];

const Event = z.object({
  type: z.string(),
  data: z.object({ content: z.string().optional(), message: z.string().optional() }).optional(),
});

const Usage = z.object({
  lastCallInputTokens: z.number(),
  lastCallOutputTokens: z.number(),
  totalNanoAiu: z.number().optional(),
});

/** Read the answer from the events `copilot --output-format=json` printed, one per line. */
export function parseCopilotOutput(stdout: string, stderr: string): string {
  let answer = '';
  for (const line of stdout.split('\n').filter(Boolean)) {
    let event: z.infer<typeof Event>;
    try {
      event = Event.parse(JSON.parse(line));
    } catch {
      throw new Error(`Copilot printed something unexpected: ${line.slice(0, 300)}`);
    }
    if (event.type === 'session.error') {
      throw new Error(`Copilot: ${event.data?.message ?? 'unknown error'}`);
    }
    if (event.type === 'assistant.message') {
      answer = event.data?.content || answer;
    }
  }
  if (!answer) {
    throw new Error(`Copilot: ${stderr.trim() || 'no answer'}`);
  }
  return answer;
}

/**
 * GitHub Copilot through its CLI's login (sign in with `copilot login` first).
 * It saves every session, so each question gets a temporary folder to save it
 * in, which also keeps personal settings and instructions out.
 */
export const copilot: Provider = {
  name: 'Copilot',
  defaultModel: 'claude-haiku-5.5',
  async ask(prompt, { model, signal }) {
    const home = await mkdtemp(join(tmpdir(), 'actual-utils-copilot-'));
    try {
      const usageFile = join(home, 'usage.json');
      const { stdout, stderr } = await runCommand(
        'copilot',
        [...ARGS, `--model=${model}`, `--usage-output-file=${usageFile}`],
        { input: prompt, signal, cwd: home, env: { COPILOT_HOME: home } },
      );
      const text = parseCopilotOutput(stdout, stderr);
      const usage = Usage.parse(JSON.parse(await readFile(usageFile, 'utf8')));
      return {
        text,
        inputTokens: usage.lastCallInputTokens,
        outputTokens: usage.lastCallOutputTokens,
        costUsd:
          usage.totalNanoAiu === undefined
            ? undefined
            : (usage.totalNanoAiu / NANO_AIU_PER_AI_CREDIT) * USD_PER_AI_CREDIT,
      };
    } finally {
      await rm(home, { recursive: true, force: true, maxRetries: 3 });
    }
  },
};
