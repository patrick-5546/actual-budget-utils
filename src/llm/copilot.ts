import { approveAll, CopilotClient, RuntimeConnection } from '@microsoft/copilot-sdk';
import type { Llm } from './llm.ts';

const DEFAULT_MODEL = 'gpt-5.6-luna';
const TIMEOUT_MS = 180_000;
const NANO_AIU_PER_AI_CREDIT = 1_000_000_000;
const USD_PER_AI_CREDIT = 0.01;

/**
 * GitHub Copilot as a JSON-answering LLM, through the Copilot CLI's login (sign
 * in with the `copilot` command first). Each question runs in a fresh session
 * with no tools, so the model only answers from the prompt.
 */
export class CopilotLlm implements Llm {
  readonly name = 'Copilot';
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

  static async start(model = DEFAULT_MODEL): Promise<CopilotLlm> {
    // In its own process, a crash of the Copilot runtime can't take down this
    // one, which may have the budget open.
    const client = new CopilotClient({
      mode: 'coding-agent',
      runtime: RuntimeConnection.forSpawnedStdio(),
    });
    await client.start();
    return new CopilotLlm(client, model);
  }

  async listModels(): Promise<{ id: string; name: string }[]> {
    return (await this.#client.listModels()).map((m) => ({ id: m.id, name: m.name }));
  }

  async ask(prompt: string): Promise<string> {
    const session = await this.#client.createSession({
      model: this.model,
      permissions: { onRequest: approveAll },
      tools: { availableTools: [] },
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
      return content;
    } finally {
      await session.disconnect();
    }
  }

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
