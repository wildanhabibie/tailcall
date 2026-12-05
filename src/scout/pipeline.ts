/**
 * Scout pipeline: resolve a mint or ticker, fetch every data group the
 * scoring rules need from CoinGecko, normalise it into ScoutFacts, and score.
 *
 * Soft-fail policy: only the token-info call is fatal (without it there is
 * no token). Holders, classic coin data, OHLCV and comparables degrade to
 * "unavailable" so a free-tier key still produces an honest, partial memo.
 */

import type { CoinGeckoClient } from "../coingecko/client.js";
import { holderPercentages } from "../coingecko/client.js";
import type { PoolResource } from "../coingecko/types.js";
import {
  scoreToken,
  type ScoutFacts,
  type ScoreReport,
} from "../scoring/rules.js";

export function num(
  v: string | number | null | undefined,
): number | null {
  if (v === null || v === undefined) return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export function looksLikeMint(input: string): boolean {
  return MINT_RE.test(input.trim());
}

export interface Resolution {
  mint: string;
  via: string;
}

export async function resolveToken(
  client: CoinGeckoClient,
  input: string,
): Promise<Resolution> {
  const trimmed = input.trim();
  if (looksLikeMint(trimmed)) return { mint: trimmed, via: "mint address" };
  const candidates = await client.onchainSearchTokens(trimmed);
  if (candidates.length === 0) {
    throw new Error(
      `Could not resolve "${input}" to a Solana token. Pass a mint address instead.`,
    );
  }
  const exact = candidates.filter(
    (c) => c.symbol.toUpperCase() === trimmed.toUpperCase(),
  );
  const pool = exact.length > 0 ? exact : candidates;
  const best = [...pool].sort(
    (a, b) => (b.gtScore ?? -1) - (a.gtScore ?? -1),
  )[0];
  return {
    mint: best.address,
    via: `onchain search (${best.symbol}, gt_score ${best.gtScore ?? "n/a"})`,
  };
}

export interface Comparables {
  categoryName: string;
  sampleSize: number;
  medianMarketCapUsd: number | null;
  medianVolume24hUsd: number | null;
  medianChange24hPct: number | null;
}

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

export interface ScoutReport {
  facts: ScoutFacts;
  score: ScoreReport;
  comparables: Comparables | null;
  resolvedVia: string;
  /** Endpoint groups that failed softly during this run, for the memo. */
  softFailures: string[];
}

async function soft<T>(fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch {
    return null;
  }
}

export async function runScout(
  client: CoinGeckoClient,
  input: string,
): Promise<ScoutReport> {
  const softFailures: string[] = [];
  const { mint, via } = await resolveToken(client, input);

  const info = await client.tokenInfo(mint);
  const attrs = info.data.attributes;

  const poolsRes = await soft(() => client.tokenTopPools(mint));
  if (!poolsRes) softFailures.push("top pools");
  const pools: PoolResource[] = poolsRes?.data ?? [];

  const reserves = pools
    .map((p) => num(p.attributes.reserve_in_usd) ?? 0)
    .filter((n) => n > 0);
  const totalReserveUsd =
    reserves.length > 0 ? reserves.reduce((a, b) => a + b, 0) : null;
  const topPool =
    pools.length > 0
      ? pools.reduce((best, p) =>
          (num(p.attributes.reserve_in_usd) ?? 0) >
          (num(best.attributes.reserve_in_usd) ?? 0)
            ? p
            : best,
        )
      : null;

  const now = Date.now();
  const materialPools = pools.filter(
    (p) => (num(p.attributes.reserve_in_usd) ?? 0) >= 1000,
  );
  const agePoolSet = materialPools.length > 0 ? materialPools : pools;
  let oldestPoolAgeDays: number | null = null;
  for (const p of agePoolSet) {
    const created = p.attributes.pool_created_at
      ? Date.parse(p.attributes.pool_created_at)
      : NaN;
    if (Number.isFinite(created)) {
      const age = (now - created) / 86_400_000;
      if (oldestPoolAgeDays === null || age > oldestPoolAgeDays) {
        oldestPoolAgeDays = age;
      }
    }
  }

  // Holder concentration (Analyst-gated; soft).
  let top10HolderSharePct: number | null = null;
  const holdersGate = await client.tokenTopHolders(mint);
  if (holdersGate.available) {
    const pcts = holderPercentages(holdersGate.data).sort((a, b) => b - a);
    if (pcts.length > 0) {
      top10HolderSharePct = pcts.slice(0, 10).reduce((a, b) => a + b, 0);
    } else {
      softFailures.push("top holders (no percentage data)");
    }
  } else {
    softFailures.push(`top holders (${holdersGate.reason})`);
  }

  // Classic coin data for ATH / 7d change / categories (soft).
  const coinId = attrs.coingecko_coin_id ?? null;
  const coin = coinId ? await soft(() => client.coinById(coinId)) : null;
  if (coinId && !coin) softFailures.push("classic coin data");

  // OHLCV history from the deepest pool (soft).
  let dailyCloses: number[] = [];
  let dailyVolumesUsd: number[] = [];
  if (topPool) {
    const ohlcv = await soft(() =>
      client.poolOhlcvDay(topPool.attributes.address, 30),
    );
    if (ohlcv) {
      const rows = [...ohlcv.data.attributes.ohlcv_list].reverse();
      dailyCloses = rows.map((r) => r[4]).filter((n) => n > 0);
      dailyVolumesUsd = rows.map((r) => r[5]);
    } else {
      softFailures.push("OHLCV history");
    }
  }

  const priceUsd = num(attrs.price_usd);
  let marketCapUsd = num(attrs.market_cap_usd);
  if (marketCapUsd === null && priceUsd !== null) {
    const circulating = num(attrs.circulating_supply);
    if (circulating !== null) marketCapUsd = priceUsd * circulating;
  }

  const facts: ScoutFacts = {
    mint,
    name: attrs.name,
    symbol: attrs.symbol,
    priceUsd,
    marketCapUsd,
    fdvUsd: num(attrs.fdv_usd),
    volume24hUsd: num(attrs.volume_usd?.h24),
    change24hPct: num(attrs.price_change_percentage?.h24),
    change7dPct: coin?.market_data?.price_change_percentage_7d ?? null,
    athUsd: coin?.market_data?.ath?.usd ?? null,
    totalReserveUsd,
    topPoolReserveUsd: topPool
      ? num(topPool.attributes.reserve_in_usd)
      : null,
    topPoolVolume24hUsd: topPool
      ? num(topPool.attributes.volume_usd?.h24)
      : null,
    topPoolAddress: topPool?.attributes.address ?? null,
    poolCount: pools.length,
    oldestPoolAgeDays,
    top10HolderSharePct,
    dailyCloses,
    dailyVolumesUsd,
  };

  // Same-category comparables (soft).
  let comparables: Comparables | null = null;
  const categoryNames = coin?.categories ?? [];
  if (categoryNames.length > 0) {
    comparables = await soft(async () => {
      const list = await client.categoriesList();
      const match = list.find((c) =>
        categoryNames.some(
          (n) => n.toLowerCase() === c.name.toLowerCase(),
        ),
      );
      if (!match) return null;
      const rows = await client.coinMarketsByCategory(match.category_id, 50);
      const others = rows.filter((r) => r.id !== coinId);
      if (others.length === 0) return null;
      return {
        categoryName: match.name,
        sampleSize: others.length,
        medianMarketCapUsd: median(
          others.map((r) => r.market_cap).filter((n): n is number => !!n),
        ),
        medianVolume24hUsd: median(
          others.map((r) => r.total_volume).filter((n): n is number => !!n),
        ),
        medianChange24hPct: median(
          others
            .map((r) => r.price_change_percentage_24h)
            .filter((n): n is number => typeof n === "number"),
        ),
      } satisfies Comparables;
    });
    if (!comparables) softFailures.push("category comparables");
  }

  return {
    facts,
    score: scoreToken(facts),
    comparables,
    resolvedVia: via,
    softFailures,
  };
}

/** Lightweight fresh snapshot for watch-mode comparisons. */
export interface TokenSnapshot {
  priceUsd: number | null;
  liquidityUsd: number | null;
  top10HolderSharePct: number | null;
}

export async function fetchTokenSnapshot(
  client: CoinGeckoClient,
  mint: string,
): Promise<TokenSnapshot> {
  const info = await client.tokenInfo(mint);
  const poolsRes = await soft(() => client.tokenTopPools(mint));
  const reserves = (poolsRes?.data ?? [])
    .map((p) => num(p.attributes.reserve_in_usd) ?? 0)
    .filter((n) => n > 0);
  let top10: number | null = null;
  const gate = await client.tokenTopHolders(mint);
  if (gate.available) {
    const pcts = holderPercentages(gate.data).sort((a, b) => b - a);
    if (pcts.length > 0) top10 = pcts.slice(0, 10).reduce((a, b) => a + b, 0);
  }
  return {
    priceUsd: num(info.data.attributes.price_usd),
    liquidityUsd:
      reserves.length > 0 ? reserves.reduce((a, b) => a + b, 0) : null,
    top10HolderSharePct: top10,
  };
}
