import { z } from "zod";
import { dataFetcher, RateLimitedFetcher } from "@/lib/polymarket/fetcher";
import {
  activityItemSchema,
  leaderboardEntrySchema,
  positionSchema,
  tradeSchema,
  walletValueSchema,
  type ActivityItem,
  type LeaderboardEntry,
  type Position,
  type Trade,
} from "@/lib/polymarket/types";

/**
 * Data API client — leaderboard, activity, trades, positions, value. One
 * function per documented endpoint. Throttled by the shared `dataFetcher`.
 */

const MAX_LIMIT = 500;

export type LeaderboardWindow = "1d" | "7d" | "30d" | "all";
export type LeaderboardSort = "profit" | "volume";

/**
 * Top wallets from /v1/leaderboard. NOTE: as of recording, the endpoint sorts
 * by PnL regardless of `sortBy` — the param is passed through but volume sorts
 * appear ignored. Phase 1 sync only uses profit, so this is not load-bearing.
 */
export async function getLeaderboard(
  params: { window: LeaderboardWindow; sortBy: LeaderboardSort; limit?: number },
  fetcher: RateLimitedFetcher = dataFetcher,
): Promise<LeaderboardEntry[]> {
  const data = await fetcher.getJson("/v1/leaderboard", {
    query: { window: params.window, sortBy: params.sortBy, limit: params.limit ?? MAX_LIMIT },
  });
  return z.array(leaderboardEntrySchema).parse(data);
}

export interface ActivityParams {
  user: string;
  start?: number; // Unix seconds
  end?: number; // Unix seconds
  type?: string; // defaults to TRADE
  sortBy?: string; // defaults to TIMESTAMP
}

// The Data API 400s past offset 3000 ("max historical activity offset of 3000
// exceeded"), so we can't reach deep history by offset alone. /activity is
// newest-first and `end` is an upper-bound timestamp filter, so we page by
// offset within a window, then advance `end` just past the oldest item seen.
const ACTIVITY_MAX_OFFSET = 2500; // offset + limit stays <= 3000

/**
 * Walks a wallet's full /activity history, newest first, using time-windowed
 * pagination to get around the offset cap. Deduplicates across window
 * boundaries by (transactionHash, asset).
 */
export async function* iterateActivity(
  params: ActivityParams,
  fetcher: RateLimitedFetcher = dataFetcher,
  opts: { maxOffset?: number } = {},
): AsyncGenerator<ActivityItem> {
  const limit = MAX_LIMIT;
  const maxOffset = opts.maxOffset ?? ACTIVITY_MAX_OFFSET;
  const seen = new Set<string>();
  let end = params.end;

  for (;;) {
    let offset = 0;
    let oldest = Infinity;
    let newInWindow = 0;

    for (;;) {
      const data = await fetcher.getJson("/activity", {
        query: {
          user: params.user,
          start: params.start,
          end,
          type: params.type ?? "TRADE",
          sortBy: params.sortBy ?? "TIMESTAMP",
          limit,
          offset,
        },
      });
      const page = z.array(activityItemSchema).parse(data);
      for (const item of page) {
        const key = `${item.transactionHash}:${item.asset}`;
        if (seen.has(key)) continue;
        seen.add(key);
        newInWindow += 1;
        if (item.timestamp < oldest) oldest = item.timestamp;
        yield item;
      }
      if (page.length < limit) return; // drained everything down to `start`
      offset += limit;
      if (offset > maxOffset) break; // hit the cap → advance the window
    }

    // No progress possible (all duplicates / no timestamps) → stop.
    if (newInWindow === 0 || !Number.isFinite(oldest)) return;
    end = oldest - 1;
  }
}

/** One newest-first page of /activity — cheap signal for pre-screening a wallet. */
export async function getRecentActivity(
  user: string,
  fetcher: RateLimitedFetcher = dataFetcher,
  limit: number = MAX_LIMIT,
): Promise<ActivityItem[]> {
  const data = await fetcher.getJson("/activity", {
    query: { user, type: "TRADE", sortBy: "TIMESTAMP", limit, offset: 0 },
  });
  return z.array(activityItemSchema).parse(data);
}

/** Collects a wallet's full /activity into an array. Beware: can be thousands. */
export async function getActivity(
  params: ActivityParams,
  fetcher: RateLimitedFetcher = dataFetcher,
  opts: { maxOffset?: number } = {},
): Promise<ActivityItem[]> {
  const out: ActivityItem[] = [];
  for await (const item of iterateActivity(params, fetcher, opts)) out.push(item);
  return out;
}

export interface TradesParams {
  /** Paired with filterAmount — both or neither, else the API 400s (gotcha #3). */
  filterType?: "CASH" | "TOKENS";
  filterAmount?: number;
  user?: string;
  start?: number;
  end?: number;
  limit?: number;
  offset?: number;
}

/** Trades across all wallets over a threshold. Used for sanity views, not the core backtest. */
export async function getTrades(
  params: TradesParams = {},
  fetcher: RateLimitedFetcher = dataFetcher,
): Promise<Trade[]> {
  if ((params.filterType === undefined) !== (params.filterAmount === undefined)) {
    throw new Error(
      "filterType and filterAmount must be provided together or omitted together (Data API returns 400 otherwise)",
    );
  }
  const data = await fetcher.getJson("/trades", {
    query: {
      filterType: params.filterType,
      filterAmount: params.filterAmount,
      user: params.user,
      start: params.start,
      end: params.end,
      limit: params.limit ?? MAX_LIMIT,
      offset: params.offset ?? 0,
    },
  });
  return z.array(tradeSchema).parse(data);
}

/** Current open positions for a wallet. */
export async function getPositions(
  params: { user: string; limit?: number },
  fetcher: RateLimitedFetcher = dataFetcher,
): Promise<Position[]> {
  const data = await fetcher.getJson("/positions", {
    query: { user: params.user, limit: params.limit },
  });
  return z.array(positionSchema).parse(data);
}

/** Total position value (USD) for a wallet, for sizing context. 0 if unknown. */
export async function getWalletValue(
  user: string,
  fetcher: RateLimitedFetcher = dataFetcher,
): Promise<number> {
  const data = await fetcher.getJson("/value", { query: { user } });
  const values = z.array(walletValueSchema).parse(data);
  return values[0]?.value ?? 0;
}
