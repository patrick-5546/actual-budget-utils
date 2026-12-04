import type { FireflyEnv } from '../config.ts';

const PAGE_LIMIT = 500;

interface Page {
  data: unknown[];
  meta: { pagination: { total_pages: number } };
}

/** A read-only client for the Firefly III API (personal access token auth). */
export class FireflyClient {
  readonly #baseUrl: string;
  readonly #headers: Record<string, string>;

  constructor(env: FireflyEnv) {
    this.#baseUrl = env.FIREFLY_III_URL.replace(/\/+$/, '');
    this.#headers = {
      accept: 'application/vnd.api+json',
      authorization: `Bearer ${env.FIREFLY_III_PAT}`,
    };
  }

  async get(path: string, params: Record<string, string | number> = {}): Promise<unknown> {
    const url = new URL(`${this.#baseUrl}/api/v1/${path}`);
    for (const [key, value] of Object.entries(params)) {
      url.searchParams.set(key, String(value));
    }
    const response = await fetch(url, {
      headers: this.#headers,
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) {
      throw new Error(`Firefly III ${path} returned HTTP ${response.status}`);
    }
    return response.json();
  }

  /** Every item of a paginated list endpoint. */
  async all(path: string, params: Record<string, string | number> = {}): Promise<unknown[]> {
    const items: unknown[] = [];
    for (let page = 1; ; page++) {
      const body = (await this.get(path, { ...params, limit: PAGE_LIMIT, page })) as Page;
      items.push(...body.data);
      if (page >= body.meta.pagination.total_pages) {
        return items;
      }
    }
  }
}
