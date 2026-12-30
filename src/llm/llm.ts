import { z } from 'zod';
import type { LlmProvider } from '../config.ts';
import { ClaudeLlm } from './claude.ts';
import { CopilotLlm } from './copilot.ts';

/** A signed-in command-line LLM that answers questions with JSON, without using any tools. */
export interface Llm {
  /** What to call it in messages. */
  readonly name: string;
  readonly model: string;
  listModels(): Promise<{ id: string; name: string }[]>;
  /** Send a prompt and return the text of the answer. */
  ask(prompt: string): Promise<string>;
  /** The tokens and cost so far, or nothing if no question was answered. */
  usageSummary(): string | undefined;
  stop(): Promise<void>;
}

const START: Record<LlmProvider, (model?: string) => Promise<Llm>> = {
  claude: async (model) => new ClaudeLlm(model),
  copilot: (model) => CopilotLlm.start(model),
};

/** Run `fn` with a started Llm (its default model if none is given), always stopping it afterwards. */
export async function withLlm<T>(
  provider: LlmProvider,
  model: string | undefined,
  fn: (llm: Llm) => Promise<T>,
): Promise<T> {
  const llm = await START[provider](model);
  try {
    return await fn(llm);
  } finally {
    const usage = llm.usageSummary();
    if (usage) {
      console.error(usage);
    }
    await llm.stop();
  }
}

const StringRecord = z.record(z.string(), z.string());

/** Strip ```json fences that models add despite being asked not to. */
function stripJsonFences(text: string): string {
  let stripped = text.trim();
  if (stripped.startsWith('```')) {
    const newline = stripped.indexOf('\n');
    stripped = newline === -1 ? stripped.slice(3) : stripped.slice(newline + 1);
    stripped = stripped.replace(/```\s*$/, '');
  }
  return stripped.trim();
}

/** Ask for a JSON object of strings (e.g. id → answer) and validate the reply's shape. */
export async function askJson(llm: Llm, prompt: string): Promise<Record<string, string>> {
  const raw = stripJsonFences(await llm.ask(prompt));
  try {
    return StringRecord.parse(JSON.parse(raw));
  } catch {
    throw new Error(`${llm.name}'s answer wasn't a JSON object of strings: ${raw.slice(0, 300)}`);
  }
}
