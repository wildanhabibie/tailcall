/**
 * TailCall market-layer tests: spec hashing/evaluation and parimutuel
 * pool math. Fully offline — no network, no keys, no chain.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  canonicalSpecJson,
  evaluateOutcome,
  hashSpec,
  marketIdFor,
  type MarketSpec,
} from "../src/markets/spec.js";
import {
  computePayouts,
  impliedProbability,
  type Stake,
} from "../src/markets/pool.js";

const SPEC: MarketSpec = {
  version: 1,
  mint: "8TiMkgvsrat9tM2esko8zVTt99LZLpefUM4SnZaziXaQ",
  symbol: "QI",
  metric: "liquidity",
  threshold: 10_000,
  createdAt: 1_765_000_000,
  resolveAt: 1_765_604_800,
};

test("spec hashing is deterministic and id derives from it", () => {
  const again: MarketSpec = { ...SPEC };
  assert.equal(canonicalSpecJson(SPEC), canonicalSpecJson(again));
  assert.equal(hashSpec(SPEC), hashSpec(again));
  assert.equal(marketIdFor(SPEC), hashSpec(SPEC).slice(0, 12));
  assert.notEqual(hashSpec({ ...SPEC, threshold: 9_999 }), hashSpec(SPEC));
});

test("outcome evaluation: threshold is inclusive, missing data never guesses", () => {
  const obs = { liquidityUsd: 10_000, marketCapUsd: null, scoreTotal: null };
  assert.equal(evaluateOutcome(SPEC, obs).outcome, "YES");
  assert.equal(
    evaluateOutcome(SPEC, { ...obs, liquidityUsd: 9_999 }).outcome,
    "NO",
  );
  assert.equal(
    evaluateOutcome(SPEC, { ...obs, liquidityUsd: null }).outcome,
    "UNRESOLVED",
  );
  const scoreSpec: MarketSpec = { ...SPEC, metric: "score", threshold: 60 };
  assert.equal(
    evaluateOutcome(scoreSpec, { liquidityUsd: null, marketCapUsd: null, scoreTotal: 65.2 }).outcome,
    "YES",
  );
});

const L = 1_000_000_000; // 1 SOL in lamports
const STAKES: Stake[] = [
  { staker: "Alice", side: "YES", lamports: 2 * L, at: 1 },
  { staker: "Bob", side: "YES", lamports: 1 * L, at: 2 },
  { staker: "Carol", side: "NO", lamports: 1 * L, at: 3 },
];

test("implied probability reflects pool shares", () => {
  assert.equal(impliedProbability(STAKES, "YES"), 0.75);
  assert.equal(impliedProbability([], "YES"), null);
});

test("parimutuel payouts split the whole pool pro-rata to winners", () => {
  const { payouts, dustLamports } = computePayouts(STAKES, "YES");
  const byStaker = Object.fromEntries(payouts.map((p) => [p.staker, p.lamports]));
  // Pool is 4 SOL; Alice holds 2/3 of the winning side, Bob 1/3.
  assert.equal(byStaker.Alice, Math.floor((4 * L * 2) / 3));
  assert.equal(byStaker.Bob, Math.floor((4 * L * 1) / 3));
  assert.equal(byStaker.Carol, undefined);
  assert.ok(dustLamports >= 0 && dustLamports < 3);
  const paid = payouts.reduce((s, p) => s + p.lamports, 0);
  assert.equal(paid + dustLamports, 4 * L);
});

test("one-sided market refunds everyone in full", () => {
  const oneSided: Stake[] = [
    { staker: "Alice", side: "YES", lamports: 1 * L, at: 1 },
    { staker: "Bob", side: "YES", lamports: 3 * L, at: 2 },
  ];
  const { payouts, dustLamports } = computePayouts(oneSided, "NO");
  const byStaker = Object.fromEntries(payouts.map((p) => [p.staker, p.lamports]));
  assert.equal(byStaker.Alice, 1 * L);
  assert.equal(byStaker.Bob, 3 * L);
  assert.equal(dustLamports, 0);
});
