/**
 * Solana report anchoring.
 *
 * The agent holds its own DEVNET wallet (keypair at AGENT_KEYPAIR_PATH,
 * outside version control). For each finished memo it:
 *   1. computes SHA-256 over the memo body (see src/report/memo.ts),
 *   2. builds a transaction with a single Memo-program instruction whose
 *      data is `tailscout:v1:<mint>:<sha256hex>:<unix-ts>`,
 *   3. signs and submits it via SOLANA_RPC_URL (devnet by default),
 *   4. returns the transaction signature for the memo footer.
 *
 * `verifyAnchor` fetches a transaction by signature, extracts the memo
 * payload from the Memo program's log line, and parses it so a caller can
 * compare the hash against a local memo file.
 *
 * No mainnet funds are used anywhere.
 */

import { createHash } from "node:crypto";
import {
  Connection,
  Keypair,
  PublicKey,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";

export const MEMO_PROGRAM_ID = new PublicKey(
  "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
);

export function hashMemo(memoText: string): string {
  return createHash("sha256").update(memoText, "utf8").digest("hex");
}

export function buildAnchorPayload(
  mint: string,
  memoHash: string,
  unixTs: number,
): string {
  return `tailscout:v1:${mint}:${memoHash}:${unixTs}`;
}

export interface ParsedAnchor {
  mint: string;
  memoHash: string;
  unixTs: number;
}

export function parseAnchorPayload(payload: string): ParsedAnchor | null {
  const parts = payload.split(":");
  if (parts.length !== 5 || parts[0] !== "tailscout" || parts[1] !== "v1") {
    return null;
  }
  const unixTs = Number(parts[4]);
  if (!Number.isFinite(unixTs) || !/^[0-9a-f]{64}$/.test(parts[3])) return null;
  return { mint: parts[2], memoHash: parts[3], unixTs };
}

export interface AnchorResult {
  signature: string;
  hash: string;
  payload: string;
  explorerUrl: string;
}

export function explorerTxUrl(signature: string): string {
  return `https://explorer.solana.com/tx/${signature}?cluster=devnet`;
}

export async function anchorMemo(opts: {
  connection: Connection;
  keypair: Keypair;
  mint: string;
  memoBody: string;
}): Promise<AnchorResult> {
  const hash = hashMemo(opts.memoBody);
  const payload = buildAnchorPayload(
    opts.mint,
    hash,
    Math.floor(Date.now() / 1000),
  );
  const instruction = new TransactionInstruction({
    keys: [],
    programId: MEMO_PROGRAM_ID,
    data: Buffer.from(payload, "utf8"),
  });
  const tx = new Transaction().add(instruction);
  const signature = await sendAndConfirmHttp(opts.connection, tx, opts.keypair);
  return { signature, hash, payload, explorerUrl: explorerTxUrl(signature) };
}

/**
 * Send a transaction and confirm it by polling getSignatureStatuses over
 * HTTP. Deliberately avoids the websocket subscription strategy used by
 * sendAndConfirmTransaction: in environments where wss is blocked or
 * proxied, the subscription never fires, the blockhash appears to expire,
 * and the helper reports failure for transactions that actually landed
 * (observed live on devnet, 2026-12-05). The signature status is the
 * ground truth; block height is only a give-up bound while no status
 * exists.
 */
export async function sendAndConfirmHttp(
  connection: Connection,
  tx: Transaction,
  signer: Keypair,
  opts: { pollMs?: number; timeoutMs?: number } = {},
): Promise<string> {
  const pollMs = opts.pollMs ?? 2000;
  const deadline = Date.now() + (opts.timeoutMs ?? 120_000);
  const latest = await connection.getLatestBlockhash("confirmed");
  tx.recentBlockhash = latest.blockhash;
  tx.lastValidBlockHeight = latest.lastValidBlockHeight;
  tx.feePayer = signer.publicKey;
  tx.sign(signer);
  const signature = await connection.sendRawTransaction(tx.serialize(), {
    skipPreflight: false,
  });
  for (;;) {
    const { value } = await connection.getSignatureStatuses([signature], {
      searchTransactionHistory: true,
    });
    const status = value[0];
    if (status) {
      if (status.err) {
        throw new Error(
          `anchor transaction ${signature} failed on-chain: ${JSON.stringify(status.err)}`,
        );
      }
      if (
        status.confirmationStatus === "confirmed" ||
        status.confirmationStatus === "finalized"
      ) {
        return signature;
      }
    } else if ((await connection.getBlockHeight("confirmed")) > latest.lastValidBlockHeight) {
      throw new Error(
        `anchor transaction ${signature} expired: block height exceeded before landing`,
      );
    }
    if (Date.now() > deadline) {
      throw new Error(`anchor transaction ${signature} not confirmed within timeout`);
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

/**
 * Fetch a transaction and extract the TailScout anchor payload from the
 * Memo program log line (`Program log: Memo (len: N): "<payload>"`).
 */
export async function verifyAnchor(
  connection: Connection,
  signature: string,
): Promise<ParsedAnchor | null> {
  const tx = await connection.getTransaction(signature, {
    commitment: "confirmed",
    maxSupportedTransactionVersion: 0,
  });
  const logs = tx?.meta?.logMessages ?? [];
  for (const line of logs) {
    // Live log format (devnet, 2026-12-05): `Memo (len 133): "<payload>"`
    // — no colon after "len". Accept both spellings.
    const match = line.match(/Memo \(len:?\s*\d+\): "(.+)"/);
    if (match) {
      const parsed = parseAnchorPayload(match[1]);
      if (parsed) return parsed;
    }
  }
  return null;
}
