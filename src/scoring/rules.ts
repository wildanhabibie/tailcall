/**
 * Transparent risk scoring.
 *
 * Every rule is a pure function over facts fetched from CoinGecko. A rule
 * returns its sub-score plus the evidence behind it (the endpoint and the raw
 * value), so the memo can cite a source for every number it prints. If the
 * data for a rule is unavailable (e.g. the caller's API plan lacks the
 * endpoint), the rule reports score: null and the total is renormalised over
 * the remaining rules — never computed from an invented default.
 *
 * All mappings are piecewise-linear over published anchor points (see the
 * README "Scoring methodology" section; the tables below are the source of
 * truth and the README mirrors them).
 */

import { EP } from "../coingecko/types.js";

export interface Evidence {
  endpoint: string;
  rawValue: unknown;
}

export interface RuleResult {
  rule: string;
  /** 0 (worst) .. 100 (best), or null when the data is unavailable. */
  score: number | null;
  evidence: Evidence[];
  note: string;
}

/** Normalised facts the pipeline builds from raw CoinGecko responses. */
export interface ScoutFacts {
  mint: string;
  name: string;
  symbol: string;
  priceUsd: number | null;
  marketCapUsd: number | null;
  fdvUsd: number | null;
  volume24hUsd: number | null;
  change24hPct: number | null;
  change7dPct: number | null;
  athUsd: number | null;
  /** Sum of reserves across the token's top pools. */
  totalReserveUsd: number | null;
  topPoolReserveUsd: number | null;
  topPoolVolume24hUsd: number | null;
  topPoolAddress: string | null;
  poolCount: number;
  /** Age in days of the oldest pool with material reserves. */
  oldestPoolAgeDays: number | null;
  /** Combined share of supply held by the 10 largest holders, percent. */
  top10HolderSharePct: number | null;
  /** Daily close prices, oldest first, up to 30 points. */
  dailyCloses: number[];
  /** Daily OHLCV volumes (USD), aligned loosely with dailyCloses. */
  dailyVolumesUsd: number[];
}

/**
 * Piecewise-linear map: given sorted [x, y] anchor points, return the y for
 * x, clamped to the end anchors outside the range.
 */
export function piecewise(points: Array<[number, number]>, x: number): number {
  if (points.length === 0) throw new Error("piecewise: no anchor points");
  if (x <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i++) {
    const [x1, y1] = points[i];
    const [x0, y0] = points[i - 1];
    if (x <= x1) {
      if (x1 === x0) return y1;
      const t = (x - x0) / (x1 - x0);
      return y0 + t * (y1 - y0);
    }
  }
  return points[points.length - 1][1];
}

const clampScore = (n: number): number => Math.max(0, Math.min(100, n));

// ---------------------------------------------------------------- rules --

export function liquidityDepth(f: ScoutFacts): RuleResult {
  const rule = "liquidityDepth";
  if (
    f.totalReserveUsd === null ||
    f.marketCapUsd === null ||
    f.marketCapUsd <= 0
  ) {
    return {
      rule,
      score: null,
      evidence: [{ endpoint: EP.tokenPools, rawValue: null }],
      note: "Liquidity unavailable: pool reserves or market cap missing.",
    };
  }
  const ratioPct = (f.totalReserveUsd / f.marketCapUsd) * 100;
  const score = clampScore(
    piecewise(
      [
        [0, 0],
        [0.5, 20],
        [1, 35],
        [2, 50],
        [5, 70],
        [10, 85],
        [20, 100],
      ],
      ratioPct,
    ),
  );
  return {
    rule,
    score,
    evidence: [
      { endpoint: EP.tokenPools, rawValue: { totalReserveUsd: f.totalReserveUsd } },
      { endpoint: EP.tokenInfo, rawValue: { marketCapUsd: f.marketCapUsd } },
    ],
    note: `Pool reserves are ${ratioPct.toFixed(2)}% of market cap across ${f.poolCount} pool(s).`,
  };
}

export function holderConcentration(f: ScoutFacts): RuleResult {
  const rule = "holderConcentration";
  if (f.top10HolderSharePct === null) {
    return {
      rule,
      score: null,
      evidence: [{ endpoint: EP.topHolders, rawValue: null }],
      note: "Holder concentration unavailable on this plan/fixture.",
    };
  }
  const share = f.top10HolderSharePct;
  const score = clampScore(
    piecewise(
      [
        [10, 100],
        [20, 85],
        [30, 70],
        [40, 55],
        [50, 40],
        [60, 25],
        [70, 12],
        [80, 0],
      ],
      share,
    ),
  );
  return {
    rule,
    score,
    evidence: [{ endpoint: EP.topHolders, rawValue: { top10SharePct: share } }],
    note: `Top 10 holders control ${share.toFixed(1)}% of supply.`,
  };
}

/** Realised daily-return volatility (percent) and max drawdown (percent). */
export function volatilityStats(closes: number[]): {
  dailyVolPct: number;
  maxDrawdownPct: number;
} | null {
  if (closes.length < 3) return null;
  const returns: number[] = [];
  for (let i = 1; i < closes.length; i++) {
    if (closes[i - 1] > 0) returns.push(closes[i] / closes[i - 1] - 1);
  }
  if (returns.length < 2) return null;
  const mean = returns.reduce((a, b) => a + b, 0) / returns.length;
  const variance =
    returns.reduce((a, b) => a + (b - mean) ** 2, 0) / returns.length;
  const dailyVolPct = Math.sqrt(variance) * 100;
  let peak = closes[0];
  let maxDd = 0;
  for (const c of closes) {
    if (c > peak) peak = c;
    if (peak > 0) maxDd = Math.max(maxDd, (1 - c / peak) * 100);
  }
  return { dailyVolPct, maxDrawdownPct: maxDd };
}

export function volatility(f: ScoutFacts): RuleResult {
  const rule = "volatility";
  const stats = volatilityStats(f.dailyCloses);
  if (!stats) {
    return {
      rule,
      score: null,
      evidence: [{ endpoint: EP.poolOhlcv, rawValue: null }],
      note: "History unavailable: fewer than 3 daily closes.",
    };
  }
  const volScore = piecewise(
    [
      [2, 100],
      [5, 80],
      [8, 60],
      [12, 40],
      [18, 20],
      [25, 0],
    ],
    stats.dailyVolPct,
  );
  const ddScore = piecewise(
    [
      [10, 100],
      [25, 80],
      [40, 60],
      [55, 40],
      [70, 20],
      [85, 0],
    ],
    stats.maxDrawdownPct,
  );
  return {
    rule,
    score: clampScore((volScore + ddScore) / 2),
    evidence: [
      {
        endpoint: EP.poolOhlcv,
        rawValue: {
          dailyVolPct: Number(stats.dailyVolPct.toFixed(2)),
          maxDrawdownPct: Number(stats.maxDrawdownPct.toFixed(2)),
          days: f.dailyCloses.length,
        },
      },
    ],
    note: `30d daily volatility ${stats.dailyVolPct.toFixed(1)}%, max drawdown ${stats.maxDrawdownPct.toFixed(1)}%.`,
  };
}

export function poolAge(f: ScoutFacts): RuleResult {
  const rule = "poolAge";
  if (f.oldestPoolAgeDays === null) {
    return {
      rule,
      score: null,
      evidence: [{ endpoint: EP.tokenPools, rawValue: null }],
      note: "Pool age unavailable: no pool creation dates returned.",
    };
  }
  const days = f.oldestPoolAgeDays;
  const score = clampScore(
    piecewise(
      [
        [0, 2],
        [1, 8],
        [7, 20],
        [14, 35],
        [30, 50],
        [90, 70],
        [180, 85],
        [365, 100],
      ],
      days,
    ),
  );
  return {
    rule,
    score,
    evidence: [
      { endpoint: EP.tokenPools, rawValue: { oldestPoolAgeDays: days } },
    ],
    note: `Oldest material pool is ${days.toFixed(1)} days old.`,
  };
}

export function marketActivity(f: ScoutFacts): RuleResult {
  const rule = "marketActivity";
  const parts: number[] = [];
  const evidence: Evidence[] = [];
  const notes: string[] = [];
  if (
    f.volume24hUsd !== null &&
    f.marketCapUsd !== null &&
    f.marketCapUsd > 0
  ) {
    const turnover = f.volume24hUsd / f.marketCapUsd;
    parts.push(
      piecewise(
        [
          [0, 5],
          [0.003, 15],
          [0.01, 30],
          [0.03, 50],
          [0.08, 70],
          [0.15, 85],
          [0.3, 100],
        ],
        turnover,
      ),
    );
    evidence.push({
      endpoint: EP.tokenInfo,
      rawValue: { volume24hUsd: f.volume24hUsd, marketCapUsd: f.marketCapUsd },
    });
    notes.push(`24h turnover ${(turnover * 100).toFixed(1)}% of market cap`);
  }
  if (f.athUsd !== null && f.priceUsd !== null && f.athUsd > 0) {
    const athRatio = f.priceUsd / f.athUsd;
    parts.push(
      piecewise(
        [
          [0, 5],
          [0.08, 15],
          [0.18, 30],
          [0.3, 50],
          [0.45, 70],
          [0.6, 85],
          [0.8, 100],
        ],
        athRatio,
      ),
    );
    evidence.push({
      endpoint: EP.coinById,
      rawValue: { athUsd: f.athUsd, priceUsd: f.priceUsd },
    });
    notes.push(`price is ${(athRatio * 100).toFixed(1)}% of ATH`);
  }
  if (parts.length === 0) {
    return {
      rule,
      score: null,
      evidence: [{ endpoint: EP.tokenInfo, rawValue: null }],
      note: "Market activity unavailable: volume/market cap and ATH both missing.",
    };
  }
  return {
    rule,
    score: clampScore(parts.reduce((a, b) => a + b, 0) / parts.length),
    evidence,
    note: `Market activity: ${notes.join("; ")}.`,
  };
}

// ------------------------------------------------------------ aggregation --

export const RULE_WEIGHTS: Record<string, number> = {
  liquidityDepth: 25,
  holderConcentration: 20,
  volatility: 20,
  poolAge: 15,
  marketActivity: 20,
};

export const ALL_RULES: Array<(f: ScoutFacts) => RuleResult> = [
  liquidityDepth,
  holderConcentration,
  volatility,
  poolAge,
  marketActivity,
];

export interface ScoreReport {
  /** Weighted total 0..100 renormalised over available rules, or null. */
  total: number | null;
  band: string;
  results: RuleResult[];
  /** Rules that could not be scored, with the reason from their note. */
  unavailable: Array<{ rule: string; note: string }>;
}

export function bandFor(total: number): string {
  if (total >= 80) return "Lower risk (for the long tail)";
  if (total >= 60) return "Moderate risk";
  if (total >= 40) return "Elevated risk";
  if (total >= 20) return "High risk";
  return "Extreme risk";
}

export function scoreToken(facts: ScoutFacts): ScoreReport {
  const results = ALL_RULES.map((fn) => fn(facts));
  let weighted = 0;
  let weightSum = 0;
  const unavailable: ScoreReport["unavailable"] = [];
  for (const r of results) {
    const w = RULE_WEIGHTS[r.rule] ?? 0;
    if (r.score === null) {
      unavailable.push({ rule: r.rule, note: r.note });
    } else {
      weighted += r.score * w;
      weightSum += w;
    }
  }
  const total = weightSum > 0 ? Math.round((weighted / weightSum) * 10) / 10 : null;
  return {
    total,
    band: total === null ? "Unscored — insufficient data" : bandFor(total),
    results,
    unavailable,
  };
}
