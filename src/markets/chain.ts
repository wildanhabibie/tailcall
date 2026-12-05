/**
 * On-chain records for markets, stakes and resolutions (Solana devnet).
 *
 * TailCall uses the Memo program as its public record layer — the same
 * mechanism TailScout already uses in production for its report anchors:
 *
 *   market creation : memo  tailcall:v1:market:<marketId>:<specHash>:<ts>
 *   stake           : SOL transfer to the market vault + memo
 *                     tailcall:v1:stake:<marketId>:<YES|NO>
 *   resolution      : memo  tailcall:v1:resolve:<marketId>:<memoHash>:<ts>
 *
 * Stakes and payouts are real devnet SOL transfers (devnet SOL has no
 * monetary value). Every payload is self-describing, so market state can
 * be audited — and in principle rebuilt — from chain data alone.
 *
 * ROADMAP (post-hackathon): replace app-held vault keypairs with a
 * Solana program holding vault PDAs, so custody is trustless. The memo
 * record layer and the TailScout resolution flow stay unchanged.
 */

import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import { MEMO_PROGRAM_ID, sendAndConfirmHttp } from "../solana/anchor.js";

function memoInstruction(payload: string): TransactionInstruction {
  return new TransactionInstruction({
    keys: [],
    programId: MEMO_PROGRAM_ID,
    data: Buffer.from(payload, "utf8"),
  });
}

export function explorerTxUrl(signature: string): string {
  return `https://explorer.solana.com/tx/${signature}?cluster=devnet`;
}

export async function anchorMarketCreation(opts: {
  connection: Connection;
  signer: Keypair;
  marketId: string;
  specHash: string;
}): Promise<string> {
  const ts = Math.floor(Date.now() / 1000);
  const payload = `tailcall:v1:market:${opts.marketId}:${opts.specHash}:${ts}`;
  const tx = new Transaction().add(memoInstruction(payload));
  return sendAndConfirmHttp(opts.connection, tx, opts.signer);
}

export async function anchorResolution(opts: {
  connection: Connection;
  signer: Keypair;
  marketId: string;
  memoHash: string;
}): Promise<string> {
  const ts = Math.floor(Date.now() / 1000);
  const payload = `tailcall:v1:resolve:${opts.marketId}:${opts.memoHash}:${ts}`;
  const tx = new Transaction().add(memoInstruction(payload));
  return sendAndConfirmHttp(opts.connection, tx, opts.signer);
}

/** Send a stake: real devnet SOL transfer to the vault, memo-tagged. */
export async function sendStake(opts: {
  connection: Connection;
  staker: Keypair;
  vaultAddress: string;
  marketId: string;
  side: "YES" | "NO";
  lamports: number;
}): Promise<string> {
  const payload = `tailcall:v1:stake:${opts.marketId}:${opts.side}`;
  const tx = new Transaction().add(
    SystemProgram.transfer({
      fromPubkey: opts.staker.publicKey,
      toPubkey: new PublicKey(opts.vaultAddress),
      lamports: opts.lamports,
    }),
    memoInstruction(payload),
  );
  return sendAndConfirmHttp(opts.connection, tx, opts.staker);
}

/** Send one settlement payout from a market vault. */
export async function sendPayout(opts: {
  connection: Connection;
  vault: Keypair;
  toAddress: string;
  lamports: number;
}): Promise<string> {
  const tx = new Transaction().add(
    SystemProgram.transfer({
      fromPubkey: opts.vault.publicKey,
      toPubkey: new PublicKey(opts.toAddress),
      lamports: opts.lamports,
    }),
  );
  return sendAndConfirmHttp(opts.connection, tx, opts.vault);
}
