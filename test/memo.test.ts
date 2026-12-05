import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ANCHOR_MARKER,
  memoBodyOf,
  renderMemo,
  renderMemoBody,
} from "../src/report/memo.js";
import { hashMemo } from "../src/solana/anchor.js";
import { scoreToken, type ScoutFacts } from "../src/scoring/rules.js";
import type { ScoutReport } from "../src/scout/pipeline.js";

function report(): ScoutReport {
  const facts: ScoutFacts = {
    mint: "Mint111111111111111111111111111111111111111",
    name: "Test Token",
    symbol: "TEST",
    priceUsd: 0.5,
    marketCapUsd: 5_000_000,
    fdvUsd: 6_000_000,
    volume24hUsd: 250_000,
    change24hPct: 3.2,
    change7dPct: -1.5,
    athUsd: 1.2,
    totalReserveUsd: 400_000,
    topPoolReserveUsd: 300_000,
    topPoolVolume24hUsd: 120_000,
    topPoolAddress: "Pool111111111111111111111111111111111111111",
    poolCount: 2,
    oldestPoolAgeDays: 45,
    top10HolderSharePct: 33,
    dailyCloses: Array.from({ length: 30 }, (_, i) => 0.5 + Math.sin(i / 4) * 0.02),
    dailyVolumesUsd: Array.from({ length: 30 }, () => 50_000),
  };
  return {
    facts,
    score: scoreToken(facts),
    comparables: null,
    resolvedVia: "mint address",
    softFailures: [],
  };
}

test("memo body round-trips through the anchor footer for hashing", () => {
  const r = report();
  const opts = { mode: "fixture" as const, fixtureName: "demo", generatedAt: new Date() };
  const body = renderMemoBody(r, opts);
  const full = renderMemo(
    r,
    opts,
    { signature: "sig123", hash: hashMemo(body), explorerUrl: "https://example.com" },
    undefined,
  );
  assert.ok(full.includes(ANCHOR_MARKER));
  assert.equal(memoBodyOf(full), body);
  assert.equal(hashMemo(memoBodyOf(full)), hashMemo(body));
});

test("memo prints fetched figures and the CoinGecko attribution", () => {
  const body = renderMemoBody(report(), {
    mode: "live",
    generatedAt: new Date(),
  });
  assert.match(body, /Test Token \(TEST\)/);
  assert.match(body, /\$5\.00M/);
  assert.match(body, /Data by CoinGecko API/);
  assert.match(body, /onchain\/networks\/solana\/tokens/);
});

test("memo marks fixture mode honestly", () => {
  const body = renderMemoBody(report(), {
    mode: "fixture",
    fixtureName: "demo",
    generatedAt: new Date(),
  });
  assert.match(body, /recorded API responses, not live data/);
});
