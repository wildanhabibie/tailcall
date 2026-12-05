import assert from "node:assert/strict";
import { test } from "node:test";
import {
  bandFor,
  holderConcentration,
  liquidityDepth,
  piecewise,
  poolAge,
  scoreToken,
  volatility,
  volatilityStats,
  type ScoutFacts,
} from "../src/scoring/rules.js";

function facts(overrides: Partial<ScoutFacts> = {}): ScoutFacts {
  return {
    mint: "Mint111111111111111111111111111111111111111",
    name: "Test Token",
    symbol: "TEST",
    priceUsd: 1,
    marketCapUsd: 10_000_000,
    fdvUsd: 12_000_000,
    volume24hUsd: 500_000,
    change24hPct: 2.5,
    change7dPct: -4,
    athUsd: 2,
    totalReserveUsd: 1_000_000,
    topPoolReserveUsd: 800_000,
    topPoolVolume24hUsd: 300_000,
    topPoolAddress: "Pool111111111111111111111111111111111111111",
    poolCount: 3,
    oldestPoolAgeDays: 120,
    top10HolderSharePct: 25,
    dailyCloses: Array.from({ length: 30 }, (_, i) => 1 + Math.sin(i / 3) * 0.05),
    dailyVolumesUsd: Array.from({ length: 30 }, () => 100_000),
    ...overrides,
  };
}

test("piecewise clamps outside the anchor range", () => {
  const pts: Array<[number, number]> = [
    [0, 0],
    [10, 100],
  ];
  assert.equal(piecewise(pts, -5), 0);
  assert.equal(piecewise(pts, 50), 100);
  assert.equal(piecewise(pts, 5), 50);
});

test("liquidityDepth: 10% reserves/market cap scores 85", () => {
  const r = liquidityDepth(facts());
  assert.equal(r.score, 85);
  assert.ok(r.evidence.length >= 1);
});

test("liquidityDepth: missing market cap is unavailable, not zero", () => {
  const r = liquidityDepth(facts({ marketCapUsd: null }));
  assert.equal(r.score, null);
});

test("holderConcentration: 25% top-10 share interpolates to 77.5", () => {
  const r = holderConcentration(facts());
  assert.equal(r.score, 77.5);
});

test("holderConcentration: unavailable when holders endpoint missing", () => {
  const r = holderConcentration(facts({ top10HolderSharePct: null }));
  assert.equal(r.score, null);
});

test("volatilityStats: flat series has zero vol and zero drawdown", () => {
  const s = volatilityStats([1, 1, 1, 1, 1]);
  assert.ok(s);
  assert.equal(s.dailyVolPct, 0);
  assert.equal(s.maxDrawdownPct, 0);
});

test("volatilityStats: halving series has 50% max drawdown", () => {
  const s = volatilityStats([100, 80, 60, 50]);
  assert.ok(s);
  assert.equal(s.maxDrawdownPct, 50);
});

test("volatility: too little history is unavailable", () => {
  const r = volatility(facts({ dailyCloses: [1, 2] }));
  assert.equal(r.score, null);
});

test("poolAge: brand-new pool scores near the floor", () => {
  const r = poolAge(facts({ oldestPoolAgeDays: 0.5 }));
  assert.ok(r.score !== null && r.score < 10);
});

test("scoreToken renormalises weights when a rule is unavailable", () => {
  const withAll = scoreToken(facts());
  const noHolders = scoreToken(facts({ top10HolderSharePct: null }));
  assert.ok(withAll.total !== null && noHolders.total !== null);
  assert.equal(noHolders.unavailable.length, 1);
  assert.equal(noHolders.unavailable[0].rule, "holderConcentration");
  // Total must stay a weighted mean of the remaining four rules.
  assert.ok(noHolders.total >= 0 && noHolders.total <= 100);
});

test("scoreToken: everything missing yields an unscored report", () => {
  const empty = facts({
    marketCapUsd: null,
    totalReserveUsd: null,
    top10HolderSharePct: null,
    dailyCloses: [],
    oldestPoolAgeDays: null,
    volume24hUsd: null,
    athUsd: null,
  });
  const s = scoreToken(empty);
  assert.equal(s.total, null);
  assert.match(s.band, /Unscored/);
});

test("bandFor thresholds", () => {
  assert.match(bandFor(90), /Lower/);
  assert.match(bandFor(65), /Moderate/);
  assert.match(bandFor(45), /Elevated/);
  assert.match(bandFor(25), /High/);
  assert.match(bandFor(5), /Extreme/);
});
