/**
 * Agent devnet wallet helpers.
 *
 * The keypair file lives OUTSIDE version control (AGENT_KEYPAIR_PATH). It is
 * a devnet-only wallet: it holds no real funds and exists so the agent can
 * sign its own report anchors. The secret key is never printed or logged.
 */

import { readFile } from "node:fs/promises";
import { Connection, Keypair, LAMPORTS_PER_SOL } from "@solana/web3.js";

export async function loadKeypair(keypairPath: string): Promise<Keypair> {
  const raw = await readFile(keypairPath, "utf8");
  const secret = JSON.parse(raw) as number[];
  if (!Array.isArray(secret) || secret.length === 0) {
    throw new Error(`Keypair file ${keypairPath} is not a secret-key array`);
  }
  return Keypair.fromSecretKey(Uint8Array.from(secret));
}

export async function getBalanceSol(
  connection: Connection,
  keypair: Keypair,
): Promise<number> {
  const lamports = await connection.getBalance(keypair.publicKey);
  return lamports / LAMPORTS_PER_SOL;
}

/**
 * Make sure the agent can pay devnet fees: if the balance is below
 * minSol, request a 1 SOL devnet airdrop. Returns the balance in SOL.
 * Throws if the faucet refuses (rate limits are common); callers treat
 * anchoring as best-effort and record the reason in the memo footer.
 */
export async function ensureFunds(
  connection: Connection,
  keypair: Keypair,
  minSol = 0.05,
): Promise<number> {
  let balance = await getBalanceSol(connection, keypair);
  if (balance >= minSol) return balance;
  const sig = await connection.requestAirdrop(
    keypair.publicKey,
    1 * LAMPORTS_PER_SOL,
  );
  const latest = await connection.getLatestBlockhash();
  await connection.confirmTransaction(
    { signature: sig, ...latest },
    "confirmed",
  );
  balance = await getBalanceSol(connection, keypair);
  return balance;
}
