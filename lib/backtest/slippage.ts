/**
 * Linear bucketed slippage (TECHNICAL_SPEC §Slippage model). Slippage is added
 * to BUY fills and subtracted from SELL fills — always in the direction that
 * hurts us. Thresholds are exported so they can be tuned from one place.
 */

export interface SlippageBucket {
  /** Upper bound (exclusive) of position size in USD; Infinity for the top bucket. */
  maxUsd: number;
  /** Price penalty in dollars (cents / 100). */
  penalty: number;
}

export const SLIPPAGE_BUCKETS: SlippageBucket[] = [
  { maxUsd: 1_000, penalty: 0.005 }, // +0.5¢
  { maxUsd: 10_000, penalty: 0.01 }, // +1.0¢
  { maxUsd: 50_000, penalty: 0.02 }, // +2.0¢
  { maxUsd: Infinity, penalty: 0.05 }, // +5.0¢
];

// Fill prices are probabilities; keep them strictly inside (0, 1) so share math
// (size / price) stays finite and a position can't be "certain".
const MIN_PRICE = 0.0001;
const MAX_PRICE = 0.9999;

export function slippagePenalty(sizeUsd: number, buckets: SlippageBucket[] = SLIPPAGE_BUCKETS): number {
  for (const bucket of buckets) {
    if (sizeUsd < bucket.maxUsd) return bucket.penalty;
  }
  return buckets[buckets.length - 1].penalty;
}

/** Applies slippage in the adverse direction and clamps into (0, 1). */
export function applySlippage(
  price: number,
  side: "BUY" | "SELL",
  sizeUsd: number,
  buckets: SlippageBucket[] = SLIPPAGE_BUCKETS,
): number {
  const penalty = slippagePenalty(sizeUsd, buckets);
  const adjusted = side === "BUY" ? price + penalty : price - penalty;
  return Math.min(MAX_PRICE, Math.max(MIN_PRICE, adjusted));
}
