/**
 * CoinGecko REST client.
 *
 * - Host and auth header follow COINGECKO_API_PLAN ("demo" | "pro"); the key
 *   comes from the environment only and is never logged or written to disk.
 * - Live requests are serialised through a small queue that honours the
 *   plan's rate limit and backs off exponentially on HTTP 429 / 5xx.
 * - Responses are cached on disk under .cache/ (gitignored) so watch mode
 *   and repeat runs do not burn quota.
 * - A fixture transport can replace the network entirely: it serves recorded
 *   responses from fixtures/<name>/ so the whole pipeline runs offline with
 *   no key at all (judges' mode).
 * - Plan-gated endpoints (top holders, Analyst-only data) fail soft through
 *   getGated(): callers get { available: false, reason } instead of a throw.
 *
 * Data by CoinGecko API.
 */

import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type {
  CategoryListEntry,
  CgSearchResponse,
  CoinByIdResponse,
  CoinMarketRow,
  Gate,
  OhlcvResponse,
  OnchainSearchToken,
  PoolListResponse,
  TokenInfoResponse,
  TopHoldersResponse,
} from "./types.js";

export class CgError extends Error {
  constructor(
    message: string,
    readonly kind: "http" | "network" | "fixture-miss" | "parse",
    readonly status?: number,
    readonly path?: string,
  ) {
    super(message);
    this.name = "CgError";
  }
}

export interface TransportResponse {
  status: number;
  body: unknown;
  retryAfterMs?: number;
}

export type Transport = (path: string) => Promise<TransportResponse>;

/** Deterministic fixture filename for a request path (path + query). */
export function fixtureKeyFor(requestPath: string): string {
  const slug = requestPath
    .replace(/^\//, "")
    .replace(/[^a-zA-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return `${slug}.json`;
}

/** Transport that serves recorded responses from fixtures/<name>/. */
export function fixtureTransport(
  fixturesDir: string,
  name: string,
): Transport {
  const dir = path.join(fixturesDir, name);
  return async (requestPath: string) => {
    const file = path.join(dir, fixtureKeyFor(requestPath));
    try {
      const raw = await readFile(file, "utf8");
      return { status: 200, body: JSON.parse(raw) as unknown };
    } catch {
      throw new CgError(
        `No recorded fixture for ${requestPath} (looked for ${file})`,
        "fixture-miss",
        404,
        requestPath,
      );
    }
  };
}

/**
 * Extract holder percentages (numbers, percent 0-100) from a top_holders
 * response. The live API nests the list at data.attributes.holders and
 * sends percentages as strings; anything unparseable is dropped rather
 * than estimated.
 */
export function holderPercentages(res: TopHoldersResponse): number[] {
  const holders = res?.data?.attributes?.holders ?? [];
  return holders
    .map((h) => {
      const n =
        typeof h?.percentage === "string"
          ? Number.parseFloat(h.percentage)
          : h?.percentage;
      return typeof n === "number" && Number.isFinite(n) ? n : null;
    })
    .filter((n): n is number => n !== null);
}

export interface CoinGeckoClientOptions {
  apiKey?: string;
  plan: "demo" | "pro";
  baseUrl?: string;
  minIntervalMs?: number;
  cacheDir?: string;
  cacheTtlMs?: number;
  /** Replaces the network (fixture mode / tests). */
  transport?: Transport;
  /** Fetch implementation override (tests). */
  fetchImpl?: typeof fetch;
}

interface CacheEntry {
  fetchedAt: number;
  body: unknown;
}

const RETRYABLE = new Set([429, 500, 502, 503, 504]);

export class CoinGeckoClient {
  readonly baseUrl: string;
  private readonly apiKey: string | undefined;
  private readonly plan: "demo" | "pro";
  private readonly minIntervalMs: number;
  private readonly cacheDir: string | undefined;
  private readonly cacheTtlMs: number;
  private readonly transport: Transport | undefined;
  private readonly fetchImpl: typeof fetch;
  private queue: Promise<void> = Promise.resolve();
  private lastRequestAt = 0;

  constructor(opts: CoinGeckoClientOptions) {
    this.apiKey = opts.apiKey;
    this.plan = opts.plan;
    this.baseUrl =
      opts.baseUrl ??
      (opts.plan === "pro"
        ? "https://pro-api.coingecko.com/api/v3"
        : "https://api.coingecko.com/api/v3");
    this.minIntervalMs = opts.minIntervalMs ?? 0;
    this.cacheDir = opts.cacheDir;
    this.cacheTtlMs = opts.cacheTtlMs ?? 5 * 60 * 1000;
    this.transport = opts.transport;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  /** True when this client serves recorded fixtures instead of the network. */
  get isFixture(): boolean {
    return this.transport !== undefined;
  }

  private async throttle(): Promise<void> {
    if (this.isFixture || this.minIntervalMs <= 0) return;
    const run = async () => {
      const wait = this.lastRequestAt + this.minIntervalMs - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      this.lastRequestAt = Date.now();
    };
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async liveFetch(requestPath: string): Promise<TransportResponse> {
    const url = `${this.baseUrl}${requestPath}`;
    const headers: Record<string, string> = { accept: "application/json" };
    if (this.apiKey) {
      headers[
        this.plan === "pro" ? "x-cg-pro-api-key" : "x-cg-demo-api-key"
      ] = this.apiKey;
    }
    let lastError: unknown;
    for (let attempt = 0; attempt < 4; attempt++) {
      await this.throttle();
      try {
        const res = await this.fetchImpl(url, { headers });
        const text = await res.text();
        let body: unknown;
        try {
          body = text ? JSON.parse(text) : null;
        } catch {
          throw new CgError(
            `CoinGecko returned non-JSON for ${requestPath}`,
            "parse",
            res.status,
            requestPath,
          );
        }
        if (RETRYABLE.has(res.status) && attempt < 3) {
          const retryAfter = res.headers.get("retry-after");
          const backoff = retryAfter
            ? Number(retryAfter) * 1000
            : 1000 * 2 ** attempt;
          await new Promise((r) => setTimeout(r, backoff));
          continue;
        }
        return { status: res.status, body };
      } catch (err) {
        if (err instanceof CgError) throw err;
        lastError = err;
        if (attempt < 3) {
          await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
          continue;
        }
      }
    }
    throw new CgError(
      `CoinGecko request failed for ${requestPath}: ${String(lastError)}`,
      "network",
      undefined,
      requestPath,
    );
  }

  private cacheFile(requestPath: string): string | undefined {
    if (!this.cacheDir || this.isFixture) return undefined;
    const hash = createHash("sha256").update(requestPath).digest("hex");
    return path.join(this.cacheDir, `${hash}.json`);
  }

  private async readCache(
    requestPath: string,
    ttlMs: number,
  ): Promise<unknown | undefined> {
    const file = this.cacheFile(requestPath);
    if (!file || ttlMs <= 0) return undefined;
    try {
      const entry = JSON.parse(await readFile(file, "utf8")) as CacheEntry;
      if (Date.now() - entry.fetchedAt <= ttlMs) return entry.body;
    } catch {
      return undefined;
    }
    return undefined;
  }

  private async writeCache(requestPath: string, body: unknown): Promise<void> {
    const file = this.cacheFile(requestPath);
    if (!file) return;
    try {
      await mkdir(path.dirname(file), { recursive: true });
      const entry: CacheEntry = { fetchedAt: Date.now(), body };
      await writeFile(file, JSON.stringify(entry), "utf8");
    } catch {
      // Cache is an optimisation; never fail a run because of it.
    }
  }

  /**
   * GET a JSON response. Throws CgError on HTTP errors. Use getGated() for
   * endpoints that may not exist on the caller's plan.
   */
  async getJson<T>(requestPath: string, opts?: { ttlMs?: number }): Promise<T> {
    const ttlMs = opts?.ttlMs ?? this.cacheTtlMs;
    const cached = await this.readCache(requestPath, ttlMs);
    if (cached !== undefined) return cached as T;

    const res = this.transport
      ? await this.transport(requestPath)
      : await this.liveFetch(requestPath);

    if (res.status < 200 || res.status >= 300) {
      throw new CgError(
        `CoinGecko HTTP ${res.status} for ${requestPath}`,
        "http",
        res.status,
        requestPath,
      );
    }
    await this.writeCache(requestPath, res.body);
    return res.body as T;
  }

  /** GET an endpoint that may be plan-gated; soft-fails to Gate. */
  async getGated<T>(
    requestPath: string,
    opts?: { ttlMs?: number },
  ): Promise<Gate<T>> {
    try {
      const data = await this.getJson<T>(requestPath, opts);
      return { available: true, data };
    } catch (err) {
      if (err instanceof CgError) {
        if (err.kind === "fixture-miss") {
          return {
            available: false,
            reason: "not present in the recorded fixture set",
          };
        }
        if (err.status === 401 || err.status === 403) {
          return {
            available: false,
            reason: `endpoint requires a higher CoinGecko plan (HTTP ${err.status})`,
          };
        }
        if (err.status === 404) {
          return { available: false, reason: "endpoint returned 404" };
        }
      }
      return {
        available: false,
        reason: `request failed: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  // ---- Endpoint methods -------------------------------------------------

  searchCoins(query: string): Promise<CgSearchResponse> {
    return this.getJson(`/search?query=${encodeURIComponent(query)}`);
  }

  /** Onchain search; returns Solana token candidates for ticker resolution. */
  async onchainSearchTokens(query: string): Promise<OnchainSearchToken[]> {
    const res = await this.getJson<{
      data?: Array<{
        id?: string;
        attributes?: {
          address?: string;
          name?: string;
          symbol?: string;
          gt_score?: number | null;
        };
        relationships?: { network?: { data?: { id?: string } } };
      }>;
    }>(`/onchain/search?query=${encodeURIComponent(query)}`);
    const out: OnchainSearchToken[] = [];
    for (const item of res.data ?? []) {
      const attrs = item.attributes ?? {};
      const networkId = item.relationships?.network?.data?.id ?? "";
      if (networkId && networkId !== "solana") continue;
      const address =
        attrs.address ??
        (item.id && item.id.includes("_")
          ? item.id.slice(item.id.lastIndexOf("_") + 1)
          : undefined);
      if (!address || !attrs.symbol) continue;
      out.push({
        address,
        name: attrs.name ?? attrs.symbol,
        symbol: attrs.symbol,
        network: "solana",
        gtScore: attrs.gt_score ?? null,
      });
    }
    return out;
  }

  coinById(id: string): Promise<CoinByIdResponse> {
    return this.getJson(
      `/coins/${encodeURIComponent(id)}?localization=false&tickers=false&market_data=true&community_data=false&developer_data=false&sparkline=false`,
    );
  }

  coinMarketsByCategory(
    categoryId: string,
    perPage = 50,
  ): Promise<CoinMarketRow[]> {
    return this.getJson(
      `/coins/markets?vs_currency=usd&category=${encodeURIComponent(categoryId)}&per_page=${perPage}&page=1&price_change_percentage=24h`,
    );
  }

  categoriesList(): Promise<CategoryListEntry[]> {
    return this.getJson(`/coins/categories/list`);
  }

  tokenInfo(mint: string): Promise<TokenInfoResponse> {
    return this.getJson(`/onchain/networks/solana/tokens/${mint}`);
  }

  tokenTopPools(mint: string): Promise<PoolListResponse> {
    return this.getJson(
      `/onchain/networks/solana/tokens/${mint}/pools?page=1`,
    );
  }

  tokenTopHolders(mint: string): Promise<Gate<TopHoldersResponse>> {
    return this.getGated(`/onchain/networks/solana/tokens/${mint}/top_holders`);
  }

  poolOhlcvDay(poolAddress: string, limit = 30): Promise<OhlcvResponse> {
    return this.getJson(
      `/onchain/networks/solana/pools/${poolAddress}/ohlcv/day?aggregate=1&limit=${limit}`,
    );
  }

  newPools(page = 1): Promise<PoolListResponse> {
    return this.getJson(
      `/onchain/networks/solana/new_pools?page=${page}&include=base_token,quote_token`,
    );
  }

  multiTokenInfo(
    mints: string[],
  ): Promise<{ data: TokenInfoResponse["data"][] }> {
    return this.getJson(
      `/onchain/networks/solana/tokens/multi/${mints.join(",")}`,
    );
  }
}
