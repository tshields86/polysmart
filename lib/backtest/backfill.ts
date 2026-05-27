import type Database from "better-sqlite3";
import { config } from "@/lib/config";
import {
  insertLeaderboardSnapshot,
  selectAllWalletTrades,
  selectResolvedMarkets,
} from "@/lib/db/queries";
import {
  reconstructPositions,
  type MarketResolution,
  type PositionTrade,
} from "@/lib/backtest/positions";

/**
 * Reconstructs historical leaderboards from synced trades so walk-forward eval
 * can ask "who led as of date T?" for dates before we began collecting live
 * snapshots.
 *
 * Honesty constraints (decided with Travis, 2026-05-27):
 *   - Ranking at T uses ONLY data with timestamp < T: trades before T and
 *     resolutions with end_date_ts < T. No future leak.
 *   - Profit is REALIZED-only: the P&L of positions CLOSED within [T-window, T]
 *     (by sell or by pre-T resolution). This diverges from Polymarket's live
 *     realized+unrealized metric — flagged in the report.
 *   - Rows are tagged source='reconstructed' to distinguish them from live ones.
 *
 * Known limitation: the candidate universe is only wallets we've synced (i.e.
 * selected on present-day prominence). The ranking is honest; the pool is not
 * fully de-biased. The backtest report must surface this.
 */

const DAY = 86400;

export interface BackfillOptions {
  db: Database.Database;
  /** Inclusive snapshot range, Unix seconds. */
  fromTs: number;
  toTs: number;
  /** Step between snapshots. Defaults to the backtest rebalance period. */
  stepSeconds?: number;
  /** Trailing window for profit. Defaults to 30 days. */
  windowSeconds?: number;
  /** Stored `window` label. Defaults to "30d". */
  windowLabel?: string;
  /** How many ranks to store per snapshot. Defaults to 500. */
  topN?: number;
  log?: (msg: string) => void;
}

export interface BackfillSummary {
  snapshots: number;
  rows: number;
}

interface WalletProfit {
  wallet: string;
  profit: number;
  volume: number;
}

export function backfillLeaderboards(opts: BackfillOptions): BackfillSummary {
  const { db } = opts;
  const step = opts.stepSeconds ?? config.backtest.rebalanceDays * DAY;
  const windowSeconds = opts.windowSeconds ?? 30 * DAY;
  const windowLabel = opts.windowLabel ?? "30d";
  const topN = opts.topN ?? 500;
  const log = opts.log ?? (() => {});

  // Load all trades once, grouped per wallet (query is ordered by wallet, ts).
  const tradesByWallet = new Map<string, PositionTrade[]>();
  for (const row of selectAllWalletTrades(db)) {
    const trade: PositionTrade = {
      conditionId: row.condition_id,
      asset: row.asset,
      side: row.side === "SELL" ? "SELL" : "BUY",
      size: row.size,
      usdcSize: row.usdc_size,
      price: row.price,
      timestamp: row.timestamp,
      outcomeIdx: row.outcome_idx,
    };
    const bucket = tradesByWallet.get(row.proxy_wallet);
    if (bucket) bucket.push(trade);
    else tradesByWallet.set(row.proxy_wallet, [trade]);
  }

  const resolvedMarkets = selectResolvedMarkets(db).filter((m) => m.end_date_ts != null);

  let snapshots = 0;
  let rows = 0;

  for (let snapshotTs = opts.fromTs; snapshotTs <= opts.toTs; snapshotTs += step) {
    const windowStart = snapshotTs - windowSeconds;

    // Resolution map as of T (end_date_ts < T) — built once, reused across wallets.
    const resolutionsAtT = new Map<string, MarketResolution>();
    for (const m of resolvedMarkets) {
      if (m.end_date_ts! < snapshotTs) {
        resolutionsAtT.set(m.condition_id, {
          resolved: true,
          endDateTs: m.end_date_ts,
          resolvedOutcomeIdx: m.resolved_outcome_idx,
          resolvedOutcomePrice: m.resolved_outcome_price,
        });
      }
    }

    const ranked: WalletProfit[] = [];
    for (const [wallet, trades] of tradesByWallet) {
      const preT = trades.filter((t) => t.timestamp < snapshotTs);
      if (preT.length === 0) continue;

      const positions = reconstructPositions(preT, resolutionsAtT);
      let profit = 0;
      for (const p of positions) {
        if (
          p.isClosed &&
          p.closeTs != null &&
          p.closeTs >= windowStart &&
          p.closeTs < snapshotTs
        ) {
          profit += p.realizedPnlUsd ?? 0;
        }
      }
      let volume = 0;
      for (const t of preT) {
        if (t.timestamp >= windowStart && t.timestamp < snapshotTs) volume += t.usdcSize;
      }
      ranked.push({ wallet, profit, volume });
    }

    ranked.sort((a, b) => b.profit - a.profit);
    const top = ranked.slice(0, topN);
    const date = new Date(snapshotTs * 1000).toISOString().slice(0, 10);

    db.transaction(() => {
      top.forEach((w, i) => {
        insertLeaderboardSnapshot(db, {
          snapshot_date: date,
          window: windowLabel,
          sort_by: "profit",
          rank: i + 1,
          proxy_wallet: w.wallet,
          profit_usd: w.profit,
          volume_usd: w.volume,
          source: "reconstructed",
        });
        rows += 1;
      });
    })();

    snapshots += 1;
    log(`backfill ${date}: ${top.length} wallets ranked`);
  }

  return { snapshots, rows };
}
