/**
 * Market specifications and outcome evaluation.
 *
 * A TailCall market is a binary question about a long-tail Solana token,
 * stated entirely in terms of numbers TailScout can fetch from CoinGecko:
 *
 *   "Will <symbol> still hold <metric> >= <threshold> at <resolveAt>?"
 *
 * The spec is canonicalised and SHA-256 hashed at creation; the hash is
 * what gets anchored on Solana devnet, so the question a market asks can
 * never be quietly edited afterwards. Evaluation is a pure function of
 * the spec and an observed snapshot — the same code path runs in tests,
 * in the demo, and in live resolution.
 */

import { createHash } from "node:crypto";

export type Metric = "liquidity" | "marketCap" | "score";
export type Outcome = "YES" | "NO" | "UNRESOLVED";

export interface MarketSpec {
  version: 1;
  /** Token mint address the market is about. */
  mint: string;
  /** Display symbol at creation time (informational only). */
  symbol: string;
  metric: Metric;
  /** For liquidity/marketCap: a USD amount. For score: points 0-100. */
  threshold: number;
  /** Unix seconds. */
  createdAt: number;
  /** Unix seconds; the market resolves at or after this time. */
  resolveAt: number;
}

/** The observed values a resolution is decided from. Null = not fetched. */
export interface Observation {
  liquidityUsd: number | null;
  marketCapUsd: number | null;
  scoreTotal: number | null;
}

export function observedValue(spec: MarketSpec, obs: Observation): number | null {
  switch (spec.metric) {
    case "liquidity":
      return obs.liquidityUsd;
    case "marketCap":
      return obs.marketCapUsd;
    case "score":
      return obs.scoreTotal;
  }
}

/**
 * Decide the outcome. A market whose metric could not be observed is
 * UNRESOLVED — never guessed. Callers keep the market open and retry.
 */
export function evaluateOutcome(spec: MarketSpec, obs: Observation): {
  outcome: Outcome;
  observed: number | null;
} {
  const observed = observedValue(spec, obs);
  if (observed === null || !Number.isFinite(observed)) {
    return { outcome: "UNRESOLVED", observed: null };
  }
  return { outcome: observed >= spec.threshold ? "YES" : "NO", observed };
}

/** Deterministic JSON: keys in a fixed order, no whitespace variance. */
export function canonicalSpecJson(spec: MarketSpec): string {
  return JSON.stringify({
    version: spec.version,
    mint: spec.mint,
    symbol: spec.symbol,
    metric: spec.metric,
    threshold: spec.threshold,
    createdAt: spec.createdAt,
    resolveAt: spec.resolveAt,
  });
}

export function hashSpec(spec: MarketSpec): string {
  return createHash("sha256").update(canonicalSpecJson(spec), "utf8").digest("hex");
}

/** Short human-shareable market id, derived from the spec hash. */
export function marketIdFor(spec: MarketSpec): string {
  return hashSpec(spec).slice(0, 12);
}

export function describeSpec(spec: MarketSpec): string {
  const when = new Date(spec.resolveAt * 1000).toISOString();
  const metricLabel =
    spec.metric === "score"
      ? `a TailScout score of at least ${spec.threshold}`
      : spec.metric === "liquidity"
        ? `total pool liquidity of at least $${spec.threshold.toLocaleString("en-US")}`
        : `a market cap of at least $${spec.threshold.toLocaleString("en-US")}`;
  return `Will ${spec.symbol} still hold ${metricLabel} at ${when}?`;
}

export function assertValidSpec(spec: MarketSpec): void {
  if (spec.version !== 1) throw new Error(`Unsupported spec version ${spec.version}`);
  if (!spec.mint) throw new Error("Market spec needs a mint");
  if (!Number.isFinite(spec.threshold) || spec.threshold < 0) {
    throw new Error("Market threshold must be a non-negative number");
  }
  if (spec.metric === "score" && spec.threshold > 100) {
    throw new Error("Score threshold cannot exceed 100");
  }
  if (spec.resolveAt <= spec.createdAt) {
    throw new Error("resolveAt must be after createdAt");
  }
}
