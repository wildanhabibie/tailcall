/**
 * Runtime configuration for TailCall.
 *
 * Adapted from TailScout's config (same env contract). Everything secret
 * arrives through the environment (a local .env file, gitignored). No API
 * key is ever read from a committed file, logged, or written to disk here.
 */

import { config as loadDotenv } from "dotenv";
import path from "node:path";

loadDotenv();

export interface AppConfig {
  coingecko: {
    apiKey: string | undefined;
    plan: "demo" | "pro";
    baseUrl: string | undefined;
    minIntervalMs: number;
    cacheDir: string;
    cacheTtlMs: number;
  };
  solana: {
    rpcUrl: string;
    keypairPath: string;
  };
  fixturesDir: string;
  /** Directory holding markets.json / vaults.json / resolutions/ (gitignored state). */
  dataDir: string;
}

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

export function loadConfig(cwd: string = process.cwd()): AppConfig {
  const plan = process.env.COINGECKO_API_PLAN === "pro" ? "pro" : "demo";
  const apiKey = process.env.COINGECKO_API_KEY?.trim() || undefined;
  return {
    coingecko: {
      apiKey,
      plan,
      baseUrl: process.env.COINGECKO_BASE_URL?.trim() || undefined,
      minIntervalMs: envInt(
        "COINGECKO_MIN_INTERVAL_MS",
        plan === "pro" ? 150 : 2500,
      ),
      cacheDir: path.resolve(cwd, ".cache"),
      cacheTtlMs: envInt("COINGECKO_CACHE_TTL_MS", 5 * 60 * 1000),
    },
    solana: {
      rpcUrl:
        process.env.SOLANA_RPC_URL?.trim() ||
        "https://api.devnet.solana.com",
      keypairPath:
        process.env.AGENT_KEYPAIR_PATH?.trim() || "./.keys/agent-devnet.json",
    },
    fixturesDir: path.resolve(cwd, "fixtures"),
    dataDir: path.resolve(cwd, "data"),
  };
}
