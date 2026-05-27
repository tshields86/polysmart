import { z } from "zod";

/**
 * Zod schemas for Polymarket API responses, grounded in recorded live shapes
 * (see tests/fixtures/polymarket/). Inferred types are exported alongside each
 * schema. Unknown extra fields are stripped, not rejected — the APIs add fields
 * frequently and we only depend on the ones below.
 *
 * Quirks baked in here:
 *   - Gamma returns `outcomes`, `outcomePrices`, `clobTokenIds` as JSON-encoded
 *     STRINGS (e.g. "[\"Yes\",\"No\"]"), not arrays. `jsonStringArray` parses them.
 *   - Leaderboard `rank` arrives as a string ("1"); we coerce to number.
 *   - `asset` (outcome token id) is a 256-bit integer — ALWAYS a string (gotcha #1).
 *   - The Data API `/trades` shape has NO `usdcSize`; `/activity` does.
 */

/** Parses a value that may be a JSON-encoded array string or an already-parsed array. */
const jsonStringArray = z.preprocess((val) => {
  if (typeof val === "string") {
    try {
      return JSON.parse(val);
    } catch {
      return val; // let the array validator surface the error
    }
  }
  return val;
}, z.array(z.string()));

export const sideSchema = z.enum(["BUY", "SELL"]);
export type Side = z.infer<typeof sideSchema>;

// ── Gamma ────────────────────────────────────────────────────────────────────

const gammaEventSchema = z.object({
  id: z.string().optional(),
  slug: z.string().optional(),
  ticker: z.string().optional(),
  title: z.string().optional(),
});

export const gammaMarketSchema = z.object({
  id: z.string().optional(),
  conditionId: z.string(),
  slug: z.string().optional(),
  question: z.string().optional(),
  endDate: z.string().nullable().optional(),
  endDateIso: z.string().nullable().optional(),
  closed: z.boolean().optional(),
  archived: z.boolean().optional(),
  active: z.boolean().optional(),
  resolvedBy: z.string().nullable().optional(),
  umaResolutionStatus: z.string().nullable().optional(),
  outcomes: jsonStringArray.optional(),
  outcomePrices: jsonStringArray.optional(),
  clobTokenIds: jsonStringArray.optional(),
  events: z.array(gammaEventSchema).optional(),
});
export type GammaMarket = z.infer<typeof gammaMarketSchema>;

// ── Data API ───────────────────────────────────────────────────────────────

export const leaderboardEntrySchema = z.object({
  rank: z.coerce.number(),
  proxyWallet: z.string(),
  userName: z.string().optional(),
  xUsername: z.string().optional(),
  verifiedBadge: z.boolean().optional(),
  vol: z.number(),
  pnl: z.number(),
  profileImage: z.string().optional(),
});
export type LeaderboardEntry = z.infer<typeof leaderboardEntrySchema>;

/** A TRADE item from /activity. Carries `usdcSize` (cash size) unlike /trades. */
export const activityItemSchema = z.object({
  proxyWallet: z.string(),
  timestamp: z.number(),
  conditionId: z.string(),
  type: z.string(),
  asset: z.string(),
  side: sideSchema,
  size: z.number(),
  usdcSize: z.number(),
  price: z.number(),
  outcomeIndex: z.number(),
  transactionHash: z.string(),
  title: z.string().optional(),
  slug: z.string().optional(),
  eventSlug: z.string().optional(),
  outcome: z.string().optional(),
  name: z.string().optional(),
  pseudonym: z.string().optional(),
});
export type ActivityItem = z.infer<typeof activityItemSchema>;

/** A trade from /trades. No `usdcSize` — derive cash as size * price if needed. */
export const tradeSchema = z.object({
  proxyWallet: z.string(),
  timestamp: z.number(),
  conditionId: z.string(),
  asset: z.string(),
  side: sideSchema,
  size: z.number(),
  price: z.number(),
  outcomeIndex: z.number(),
  transactionHash: z.string(),
  title: z.string().optional(),
  slug: z.string().optional(),
  eventSlug: z.string().optional(),
  outcome: z.string().optional(),
  name: z.string().optional(),
  pseudonym: z.string().optional(),
});
export type Trade = z.infer<typeof tradeSchema>;

export const positionSchema = z.object({
  proxyWallet: z.string(),
  asset: z.string(),
  conditionId: z.string(),
  size: z.number(),
  avgPrice: z.number().optional(),
  curPrice: z.number().optional(),
  initialValue: z.number().optional(),
  currentValue: z.number().optional(),
  cashPnl: z.number().optional(),
  percentPnl: z.number().optional(),
  realizedPnl: z.number().optional(),
  outcomeIndex: z.number().optional(),
  redeemable: z.boolean().optional(),
  negativeRisk: z.boolean().optional(),
  oppositeAsset: z.string().optional(),
  title: z.string().optional(),
  slug: z.string().optional(),
  eventSlug: z.string().optional(),
  outcome: z.string().optional(),
  endDate: z.string().nullable().optional(),
});
export type Position = z.infer<typeof positionSchema>;

export const walletValueSchema = z.object({
  user: z.string(),
  value: z.number(),
});
export type WalletValue = z.infer<typeof walletValueSchema>;
