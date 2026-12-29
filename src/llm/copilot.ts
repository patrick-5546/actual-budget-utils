import { createRequire } from 'node:module';
import { approveAll, CopilotClient } from '@github/copilot-sdk';
import { z } from 'zod';

/**
 * GitHub Copilot as a JSON-answering LLM, through the Copilot CLI's login
 * (the `copilot` command must be installed and signed in). Each question runs
 * in a fresh session with no tools, so the model only answers from the prompt.
 */
export const DEFAULT_MODEL = 'gpt-5.6-luna';
const TIMEOUT_MS = 180_000;
const NANO_AIU_PER_AI_CREDIT = 1_000_000_000;
const USD_PER_AI_CREDIT = 0.01;

const StringRecord = z.record(z.string(), z.string());

/** Strip ```json fences that models add despite being asked not to. */
export function stripJsonFences(text: string): string {
  let stripped = text.trim();
  if (stripped.startsWith('```')) {
    const newline = stripped.indexOf('\n');
    stripped = newline === -1 ? stripped.slice(3) : stripped.slice(newline + 1);
    stripped = stripped.replace(/```\s*$/, '');
  }
  return stripped.trim();
}

export class Llm {
  readonly #client: CopilotClient;
  readonly model: string;
  #inputTokens = 0;
  #outputTokens = 0;
  #nanoAiu = 0;
  #costKnown = true;

  private constructor(client: CopilotClient, model: string) {
    this.#client = client;
    this.model = model;
  }

  static async start(model = DEFAULT_MODEL): Promise<Llm> {
    // @github/copilot is pinned to the CLI version this SDK speaks to; without
    // COPILOT_AUTO_UPDATE=false it would hand off to a newer installed CLI.
    const cliPath = createRequire(import.meta.url).resolve('@github/copilot/npm-loader.js');
    const client = new CopilotClient({
      env: { ...process.env, COPILOT_CLI_PATH: cliPath, COPILOT_AUTO_UPDATE: 'false' },
    });
    try {
      await client.start();
    } catch (error) {
      throw new Error(
        `${(error as Error).message} (@github/copilot must be the version that ` +
          '@github/copilot-sdk expects: see node_modules/@github/copilot-sdk/dist/cliVersion.js)',
      );
    }
    return new Llm(client, model);
  }

  async listModels(): Promise<{ id: string; name: string }[]> {
    return (await this.#client.listModels()).map((m) => ({ id: m.id, name: m.name }));
  }

  /** Ask for a JSON object of strings (e.g. id → answer) and validate the reply's shape. */
  async askJson(prompt: string): Promise<Record<string, string>> {
    const session = await this.#client.createSession({
      model: this.model,
      onPermissionRequest: approveAll,
      availableTools: [],
    });
    try {
      const reply = await session.sendAndWait({ prompt }, TIMEOUT_MS);
      const usage = await session.rpc.usage.getMetrics();
      this.#inputTokens += usage.lastCallInputTokens;
      this.#outputTokens += usage.lastCallOutputTokens;
      if (usage.totalNanoAiu === undefined) {
        this.#costKnown = false;
      } else {
        this.#nanoAiu += usage.totalNanoAiu;
      }
      const content = reply?.data.content;
      if (!content) {
        throw new Error('Copilot returned no answer');
      }
      const raw = stripJsonFences(content);
      try {
        return StringRecord.parse(JSON.parse(raw));
      } catch {
        throw new Error(`Copilot's answer wasn't a JSON object of strings: ${raw.slice(0, 300)}`);
      }
    } finally {
      await session.disconnect();
    }
  }

  /** The tokens and cost so far, or nothing if no question was answered. */
  usageSummary(): string | undefined {
    if (this.#inputTokens === 0) {
      return undefined;
    }
    const credits = this.#nanoAiu / NANO_AIU_PER_AI_CREDIT;
    const cost = this.#costKnown
      ? `${credits.toFixed(4)} AI credits ($${(credits * USD_PER_AI_CREDIT).toFixed(4)})`
      : 'cost unavailable';
    return (
      `Copilot (${this.model}): ${this.#inputTokens.toLocaleString()} input and ` +
      `${this.#outputTokens.toLocaleString()} output tokens; ${cost}`
    );
  }

  async stop(): Promise<void> {
    await this.#client.stop();
  }
}

/** Run `fn` with a started Llm, always stopping the Copilot CLI afterwards. */
export async function withLlm<T>(model: string, fn: (llm: Llm) => Promise<T>): Promise<T> {
  const llm = await Llm.start(model);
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
