import { once } from 'node:events';
import { withBudget } from '../actual/client.ts';
import { defaultLlmProvider, loadAccountsConfig } from '../config.ts';
import { createGui } from '../gui/server.ts';
import { withLlm } from '../llm/llm.ts';

/** Serve the web page to this computer until interrupted. */
export async function serve({ port }: { port: string }): Promise<void> {
  if (!/^\d+$/.test(port) || Number(port) > 65_535) {
    throw new Error(`--port must be a number up to 65535, not ${port}`);
  }
  const server = createGui({
    withBudget,
    withLlm: async (fn) => withLlm(defaultLlmProvider(), undefined, fn),
    loadConfig: loadAccountsConfig,
  });
  server.listen(Number(port), '127.0.0.1');
  try {
    await once(server, 'listening');
  } catch (error) {
    throw (error as NodeJS.ErrnoException).code === 'EADDRINUSE'
      ? new Error(`Port ${port} is in use, maybe by another \`serve\`; pick one with --port`)
      : error;
  }
  console.log(`Open http://127.0.0.1:${port} in your browser. Ctrl+C stops it.`);
}
