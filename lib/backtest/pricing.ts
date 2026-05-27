/**
 * Price-at-time lookup (TECHNICAL_SPEC §Price-at-time). The fill price for an
 * asset at time `ts` is derived from observed trades on that asset (more honest
 * about achievable fills than /prices-history):
 *
 *   1. Nearest trade AT/AFTER ts within the window (default 60 min) → its price.
 *   2. Else, if trades exist both before and after ts → linear interpolation.
 *   3. Else → null (market too illiquid; the signal is dropped).
 */

export interface PricePoint {
  timestamp: number;
  price: number;
}

const NEAR_AFTER_WINDOW_SECONDS = 60 * 60;

/** Index of the first point with timestamp >= ts (lower bound). `points` must be sorted asc. */
function lowerBound(points: PricePoint[], ts: number): number {
  let lo = 0;
  let hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].timestamp < ts) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function priceAtTime(
  points: PricePoint[],
  ts: number,
  nearAfterWindowSeconds: number = NEAR_AFTER_WINDOW_SECONDS,
): number | null {
  if (points.length === 0) return null;

  const i = lowerBound(points, ts);
  const after = i < points.length ? points[i] : null;
  const before = i > 0 ? points[i - 1] : null;

  // 1. Nearest at/after ts within the window.
  if (after && after.timestamp - ts <= nearAfterWindowSeconds) {
    return after.price;
  }

  // 2. Interpolate between the nearest before and after (any distance).
  if (before && after) {
    const span = after.timestamp - before.timestamp;
    if (span <= 0) return before.price;
    const frac = (ts - before.timestamp) / span;
    return before.price + (after.price - before.price) * frac;
  }

  // 3. Nothing usable.
  return null;
}
