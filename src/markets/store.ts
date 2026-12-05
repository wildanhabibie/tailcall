/**
 * Market state store.
 *
 * Prototype-grade persistence: one JSON file (data/markets.json,
 * gitignored) holding every market, its stakes, and its resolution.
 * The on-chain anchors are the tamper-evident record; this file is the
 * app's working state. A production version would index the Memo
 * payloads and rebuild this state from chain — the payload formats in
 * chain.ts are designed so that rebuild is possible.
 *
 * Vault secret keys live in a SEPARATE file (data/vaults.json, also
 * gitignored, devnet-only funds). They never enter this store, the repo,
 * or any log line.
 */

import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import type { MarketSpec, Outcome } from "./spec.js";
import type { Stake } from "./pool.js";

export type MarketStatus = "open" | "resolved";

export interface Resolution {
  outcome: Outcome;
  /** The metric value observed at resolution time. */
  observed: number | null;
  /** TailScout score at resolution time (context for the memo). */
  scoreTotal: number | null;
  /** File name of the resolution memo under data/resolutions/. */
  memoFile: string;
  /** SHA-256 of the resolution memo body. */
  memoHash: string;
  /** Devnet tx anchoring the memo hash (null when anchoring failed). */
  anchorSignature: string | null;
  /** Payout transfers actually sent: staker -> tx signature. */
  payoutSignatures: Record<string, string>;
  dustLamports: number;
  resolvedAt: number;
}

export interface Market {
  id: string;
  spec: MarketSpec;
  specHash: string;
  /** Per-market vault address (base58) holding the pool on devnet. */
  vaultAddress: string;
  /** Devnet tx anchoring the spec hash at creation (null when offline). */
  creationTx: string | null;
  status: MarketStatus;
  stakes: Stake[];
  resolution: Resolution | null;
}

export interface Store {
  version: 1;
  markets: Market[];
}

export function storePath(dataDir: string): string {
  return path.join(dataDir, "markets.json");
}

export function vaultsPath(dataDir: string): string {
  return path.join(dataDir, "vaults.json");
}

export async function loadStore(dataDir: string): Promise<Store> {
  try {
    const raw = await readFile(storePath(dataDir), "utf8");
    const parsed = JSON.parse(raw) as Store;
    if (parsed.version !== 1 || !Array.isArray(parsed.markets)) {
      throw new Error("markets.json has an unsupported shape");
    }
    return parsed;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return { version: 1, markets: [] };
    }
    throw err;
  }
}

export async function saveStore(dataDir: string, store: Store): Promise<void> {
  await mkdir(dataDir, { recursive: true });
  await writeFile(storePath(dataDir), JSON.stringify(store, null, 2), "utf8");
}

/** Vault secrets: marketId -> secret key array. Devnet only, gitignored. */
export async function loadVaultSecrets(
  dataDir: string,
): Promise<Record<string, number[]>> {
  try {
    const raw = await readFile(vaultsPath(dataDir), "utf8");
    return JSON.parse(raw) as Record<string, number[]>;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw err;
  }
}

export async function saveVaultSecrets(
  dataDir: string,
  secrets: Record<string, number[]>,
): Promise<void> {
  await mkdir(dataDir, { recursive: true });
  await writeFile(vaultsPath(dataDir), JSON.stringify(secrets), {
    encoding: "utf8",
    mode: 0o600,
  });
}

export function findMarket(store: Store, marketId: string): Market {
  const market = store.markets.find((m) => m.id === marketId);
  if (!market) throw new Error(`No market with id ${marketId}`);
  return market;
}
