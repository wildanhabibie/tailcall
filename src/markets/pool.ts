/**
 * Parimutuel pool math.
 *
 * TailCall deliberately uses the simplest market mechanism that is real:
 * all stakes on a market form one pool; when the market resolves, the
 * winning side splits the whole pool pro-rata to stake. No AMM curve, no
 * order book, no leverage — the product's novelty is the resolution
 * source (TailScout's anchored evidence), not the pricing mechanism.
 *
 * All amounts are integer lamports. Payouts are floored; the leftover
 * dust (always < number of winners) stays in the vault and is reported.
 */

export type Side = "YES" | "NO";

export interface Stake {
  /** Staker wallet (base58). */
  staker: string;
  side: Side;
  lamports: number;
  /** Devnet transaction signature of the stake transfer, when on-chain. */
  txSignature?: string;
  /** Unix seconds. */
  at: number;
}

export function sideTotal(stakes: Stake[], side: Side): number {
  return stakes
    .filter((s) => s.side === side)
    .reduce((sum, s) => sum + s.lamports, 0);
}

export function totalPool(stakes: Stake[]): number {
  return stakes.reduce((sum, s) => sum + s.lamports, 0);
}

/**
 * Pool-implied probability of a side (0..1), or null when that side has
 * no stakes yet. This is the price the UI shows.
 */
export function impliedProbability(stakes: Stake[], side: Side): number | null {
  const total = totalPool(stakes);
  if (total === 0) return null;
  return sideTotal(stakes, side) / total;
}

export interface Payout {
  staker: string;
  lamports: number;
}

/**
 * Compute settlement payouts for a resolved market.
 * - Winners (stakes on `outcome`) split the full pool pro-rata.
 * - If nobody backed the winning side, every staker is refunded in full
 *   (the market was one-sided; nobody should lose to an empty book).
 * - Returns payouts aggregated per staker, plus lamport dust left over.
 */
export function computePayouts(
  stakes: Stake[],
  outcome: Exclude<Side, never>,
): { payouts: Payout[]; dustLamports: number } {
  const total = totalPool(stakes);
  if (total === 0) return { payouts: [], dustLamports: 0 };
  const winTotal = sideTotal(stakes, outcome);
  const effective =
    winTotal === 0
      ? stakes // one-sided market: refund everyone
      : stakes.filter((s) => s.side === outcome);
  const effectiveTotal =
    winTotal === 0 ? total : winTotal;

  const perStaker = new Map<string, number>();
  let paid = 0;
  for (const s of effective) {
    const share = Math.floor((total * s.lamports) / effectiveTotal);
    perStaker.set(s.staker, (perStaker.get(s.staker) ?? 0) + share);
    paid += share;
  }
  return {
    payouts: [...perStaker.entries()].map(([staker, lamports]) => ({
      staker,
      lamports,
    })),
    dustLamports: total - paid,
  };
}
