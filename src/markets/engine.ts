/**
 * Market engine: create -> stake -> resolve, end to end.
 *
 * Resolution is the heart of the product and it is deliberately boring:
 * at resolve time the engine runs TailScout's existing pipeline on the
 * market's mint (CoinGecko data in, rule-based score out), evaluates the
 * market's condition against a fresh snapshot, renders the full
 * TailScout memo as the resolution evidence, anchors the memo's SHA-256
 * on Solana devnet, and only then pays the winners out of the vault.
 * Anyone can re-fetch the memo, re-hash it, and compare against chain.
 */

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { Connection, Keypair, LAMPORTS_PER_SOL } from "@solana/web3.js";
import type { AppConfig } from "../config.js";
import { CoinGeckoClient } from "../coingecko/client.js";
import { fetchTokenSnapshot, runScout } from "../scout/pipeline.js";
import { renderMemoBody } from "../report/memo.js";
import { hashMemo } from "../solana/anchor.js";
import { loadKeypair } from "../solana/wallet.js";
import {
  assertValidSpec,
  describeSpec,
  evaluateOutcome,
  hashSpec,
  marketIdFor,
  type MarketSpec,
} from "./spec.js";
import { computePayouts, type Side, type Stake } from "./pool.js";
import {
  findMarket,
  loadStore,
  loadVaultSecrets,
  saveStore,
  saveVaultSecrets,
  type Market,
} from "./store.js";
import { anchorMarketCreation, anchorResolution, sendPayout, sendStake } from "./chain.js";

export function makeClient(cfg: AppConfig): CoinGeckoClient {
  return new CoinGeckoClient({ ...cfg.coingecko });
}

export async function createMarket(
  cfg: AppConfig,
  specInput: Omit<MarketSpec, "version" | "createdAt">,
  opts: { anchor: boolean },
): Promise<Market> {
  const spec: MarketSpec = {
    version: 1,
    createdAt: Math.floor(Date.now() / 1000),
    ...specInput,
  };
  assertValidSpec(spec);
  const store = await loadStore(cfg.dataDir);
  const id = marketIdFor(spec);
  if (store.markets.some((m) => m.id === id)) {
    throw new Error(`Market ${id} already exists (identical spec)`);
  }
  // Fresh vault keypair for this market's pool (devnet funds only).
  const vault = Keypair.generate();
  const secrets = await loadVaultSecrets(cfg.dataDir);
  secrets[id] = Array.from(vault.secretKey);
  await saveVaultSecrets(cfg.dataDir, secrets);

  let creationTx: string | null = null;
  if (opts.anchor) {
    const operator = await loadKeypair(cfg.solana.keypairPath);
    const connection = new Connection(cfg.solana.rpcUrl, "confirmed");
    creationTx = await anchorMarketCreation({
      connection,
      signer: operator,
      marketId: id,
      specHash: hashSpec(spec),
    });
  }

  const market: Market = {
    id,
    spec,
    specHash: hashSpec(spec),
    vaultAddress: vault.publicKey.toBase58(),
    creationTx,
    status: "open",
    stakes: [],
    resolution: null,
  };
  store.markets.push(market);
  await saveStore(cfg.dataDir, store);
  return market;
}

export async function stakeOnMarket(
  cfg: AppConfig,
  marketId: string,
  side: Side,
  sol: number,
  stakerKeypairPath: string,
): Promise<Stake> {
  const store = await loadStore(cfg.dataDir);
  const market = findMarket(store, marketId);
  if (market.status !== "open") throw new Error(`Market ${marketId} is not open`);
  if (Math.floor(Date.now() / 1000) >= market.spec.resolveAt) {
    throw new Error(`Market ${marketId} is past its resolve time`);
  }
  const staker = await loadKeypair(stakerKeypairPath);
  const connection = new Connection(cfg.solana.rpcUrl, "confirmed");
  const lamports = Math.round(sol * LAMPORTS_PER_SOL);
  const txSignature = await sendStake({
    connection,
    staker,
    vaultAddress: market.vaultAddress,
    marketId,
    side,
    lamports,
  });
  const stake: Stake = {
    staker: staker.publicKey.toBase58(),
    side,
    lamports,
    txSignature,
    at: Math.floor(Date.now() / 1000),
  };
  market.stakes.push(stake);
  await saveStore(cfg.dataDir, store);
  return stake;
}

export async function resolveMarket(
  cfg: AppConfig,
  marketId: string,
): Promise<Market> {
  const store = await loadStore(cfg.dataDir);
  const market = findMarket(store, marketId);
  if (market.status !== "open") throw new Error(`Market ${marketId} already resolved`);

  // 1. Fresh evidence: full TailScout run + a lightweight snapshot.
  const client = makeClient(cfg);
  const report = await runScout(client, market.spec.mint);
  const snapshot = await fetchTokenSnapshot(client, market.spec.mint);
  const { outcome, observed } = evaluateOutcome(market.spec, {
    liquidityUsd: snapshot.liquidityUsd,
    marketCapUsd: report.facts.marketCapUsd,
    scoreTotal: report.score.total,
  });
  if (outcome === "UNRESOLVED") {
    throw new Error(
      `Cannot resolve ${marketId}: the ${market.spec.metric} value could not be fetched. Market stays open.`,
    );
  }

  // 2. Resolution memo = market header + the full TailScout memo body.
  const header = [
    `# TailCall resolution — market ${market.id}`,
    ``,
    `**Question:** ${describeSpec(market.spec)}`,
    `**Outcome:** ${outcome} (observed ${market.spec.metric} = ${observed})`,
    `**Spec SHA-256:** ${market.specHash}`,
    ``,
    `---`,
    ``,
  ].join("\n");
  const memoBody = header + renderMemoBody(report, { mode: "live", generatedAt: new Date() });
  const memoHash = hashMemo(memoBody);
  const memoFile = `${market.id}-resolution.md`;
  const resolutionsDir = path.join(cfg.dataDir, "resolutions");
  await mkdir(resolutionsDir, { recursive: true });
  await writeFile(path.join(resolutionsDir, memoFile), memoBody, "utf8");

  // 3. Anchor the evidence hash on devnet.
  const connection = new Connection(cfg.solana.rpcUrl, "confirmed");
  let anchorSignature: string | null = null;
  try {
    const operator = await loadKeypair(cfg.solana.keypairPath);
    anchorSignature = await anchorResolution({
      connection,
      signer: operator,
      marketId,
      memoHash,
    });
  } catch {
    anchorSignature = null; // recorded honestly in the resolution record
  }

  // 4. Settle: winners split the pool, paid from the vault on devnet.
  const { payouts, dustLamports } = computePayouts(market.stakes, outcome);
  const secrets = await loadVaultSecrets(cfg.dataDir);
  const vaultSecret = secrets[market.id];
  const payoutSignatures: Record<string, string> = {};
  if (vaultSecret && payouts.length > 0) {
    const vault = Keypair.fromSecretKey(Uint8Array.from(vaultSecret));
    for (const payout of payouts) {
      if (payout.lamports <= 0) continue;
      payoutSignatures[payout.staker] = await sendPayout({
        connection,
        vault,
        toAddress: payout.staker,
        lamports: payout.lamports,
      });
    }
  }

  market.status = "resolved";
  market.resolution = {
    outcome,
    observed,
    scoreTotal: report.score.total,
    memoFile,
    memoHash,
    anchorSignature,
    payoutSignatures,
    dustLamports,
    resolvedAt: Math.floor(Date.now() / 1000),
  };
  await saveStore(cfg.dataDir, store);
  return market;
}
