import { z } from 'zod';
import type { LlmProvider } from '../config.ts';
import { claude } from './claude.ts';
import { copilot } from './copilot.ts';

export interface Answer {
  text: string;
  inputTokens: number;
  outputTokens: number;
  /** What it would cost without a subscription, if known. */
  costUsd?: number;
}

/** An LLM's signed-in command-line tool, asked one question per process and given no tools. */
export interface Provider {
  /** What to call it in messages. */
  name: string;
  defaultModel: string;
  ask(prompt: string, options: { model: string; signal: AbortSignal }): Promise<Answer>;
}

const PROVIDERS: Record<LlmProvider, Provider> = { claude, copilot };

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

export class Llm {
  readonly #provider: Provider;
  readonly #model: string;
  readonly #abort = new AbortController();
  #inputTokens = 0;
  #outputTokens = 0;
  #costUsd: number | undefined = 0;

  constructor(provider: Provider, model = provider.defaultModel) {
    this.#provider = provider;
    this.#model = model;
  }

  get name(): string {
    return this.#provider.name;
  }

  /** Ask for a JSON object of strings (e.g. id → answer) and validate the reply's shape. */
  async askJson(prompt: string): Promise<Record<string, string>> {
    const answer = await this.#provider.ask(prompt, {
      model: this.#model,
      signal: this.#abort.signal,
    });
    this.#inputTokens += answer.inputTokens;
    this.#outputTokens += answer.outputTokens;
    this.#costUsd =
      this.#costUsd === undefined || answer.costUsd === undefined
        ? undefined
        : this.#costUsd + answer.costUsd;
    const raw = stripJsonFences(answer.text);
    try {
      return StringRecord.parse(JSON.parse(raw));
    } catch {
      throw new Error(
        `${this.name}'s answer wasn't a JSON object of strings: ${raw.slice(0, 300)}`,
      );
    }
  }

  /** The tokens and cost so far, or nothing if no question was answered. */
  usageSummary(): string | undefined {
    if (this.#inputTokens === 0) {
      return undefined;
    }
    const cost =
      this.#costUsd === undefined ? 'cost unavailable' : `worth $${this.#costUsd.toFixed(4)}`;
    return (
      `${this.name} (${this.#model}): ${this.#inputTokens.toLocaleString()} input and ` +
      `${this.#outputTokens.toLocaleString()} output tokens, ${cost}`
    );
  }

  /** End any question still running, e.g. after another one failed. */
  stop(): void {
    this.#abort.abort();
  }
}

/** Run `fn` with an LLM, on its default model if none is given. */
export async function withLlm<T>(
  provider: LlmProvider,
  model: string | undefined,
  fn: (llm: Llm) => Promise<T>,
): Promise<T> {
  const llm = new Llm(PROVIDERS[provider], model);
  try {
    return await fn(llm);
  } finally {
    llm.stop();
    const usage = llm.usageSummary();
    if (usage) {
      console.error(usage);
    }
  }
}
