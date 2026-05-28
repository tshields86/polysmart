import type Database from "better-sqlite3";
import {
  selectSyncableWallets,
  selectWalletMarketResolutions,
  selectWalletTrades,
  updateWalletClassification,
  type MarketResolutionRow,
  type WalletTradeRow,
} from "@/lib/db/queries";
import {
  classifyWallet,
  DEFAULT_THRESHOLDS,
  type Classification,
  type ClassificationResult,
  type FilterThresholds,
} from "@/lib/backtest/filters";
import type { MarketResolution, PositionTrade } from "@/lib/backtest/positions";

/**
 * Storage glue between the pure classifier and SQLite. Loads a wallet's trades
 * and the resolution state of its markets, classifies, and persists the result.
 * Used by sync:wallets (per-wallet, after sync) and classify:all (CLI).
 */

function toPositionTrade(row: WalletTradeRow): PositionTrade {
  return {
    conditionId: row.condition_id,
    asset: row.asset,
    side: row.side === "SELL" ? "SELL" : "BUY",
    size: row.size,
    usdcSize: row.usdc_size,
    price: row.price,
    timestamp: row.timestamp,
    outcomeIdx: row.outcome_idx,
  };
}

function toResolution(row: MarketResolutionRow): MarketResolution {
  return {
    resolved: row.resolved === 1,
    endDateTs: row.end_date_ts,
    resolvedOutcomeIdx: row.resolved_outcome_idx,
    resolvedOutcomePrice: row.resolved_outcome_price,
  };
}

export function classifyStoredWallet(
  db: Database.Database,
  proxyWallet: string,
  thresholds: FilterThresholds = DEFAULT_THRESHOLDS,
): ClassificationResult {
  const trades = selectWalletTrades(db, proxyWallet).map(toPositionTrade);
  const resolutions = new Map<string, MarketResolution>();
  for (const row of selectWalletMarketResolutions(db, proxyWallet)) {
    resolutions.set(row.condition_id, toResolution(row));
  }

  const result = classifyWallet({ trades, resolutions, thresholds });
  updateWalletClassification(db, {
    proxy_wallet: proxyWallet,
    classification: result.classification,
    reason: result.reason,
    classified_at_ts: Math.floor(Date.now() / 1000),
  });
  return result;
}

export interface ClassifyAllSummary {
  walletsClassified: number;
  counts: Record<Classification, number>;
}

export function classifyAllWallets(
  db: Database.Database,
  thresholds: FilterThresholds = DEFAULT_THRESHOLDS,
  opts: { log?: (msg: string) => void } = {},
): ClassifyAllSummary {
  const log = opts.log ?? (() => {});
  const counts: Record<Classification, number> = {
    smart_money: 0,
    market_maker: 0,
    arbitrageur: 0,
    unknown: 0,
  };
  // Reuses the !excluded filter; classification overwrites prior values.
  const wallets = selectSyncableWallets(db);
  log(`classify:all — ${wallets.length} wallet(s)`);
  let i = 0;
  for (const { proxy_wallet } of wallets) {
    i += 1;
    const { classification } = classifyStoredWallet(db, proxy_wallet, thresholds);
    counts[classification] += 1;
    log(`  [${i}/${wallets.length}] ${proxy_wallet}: ${classification}`);
  }
  return { walletsClassified: wallets.length, counts };
}
