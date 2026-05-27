import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type Database from "better-sqlite3";

/**
 * Named prepared-statement helpers. Raw SQL lives in lib/db/sql/*.sql and is
 * read once at module load (cost paid once, per convention). better-sqlite3
 * caches the prepared statement per connection, so `db.prepare(sql)` on each
 * call is cheap. Every helper passes the EXACT named-param object the statement
 * expects — better-sqlite3 rejects unexpected keys.
 */

const SQL_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "sql");
const load = (file: string): string => fs.readFileSync(path.join(SQL_DIR, file), "utf8");

const SQL = {
  insertLeaderboardSnapshot: load("insert_leaderboard_snapshot.sql"),
  upsertWalletSeen: load("upsert_wallet_seen.sql"),
  selectSyncableWallets: load("select_syncable_wallets.sql"),
  upsertTrade: load("upsert_trade.sql"),
  updateWalletAfterSync: load("update_wallet_after_sync.sql"),
  selectConditionIdsNeedingSync: load("select_condition_ids_needing_sync.sql"),
  upsertMarket: load("upsert_market.sql"),
  selectWallet: load("select_wallet.sql"),
  deleteWalletTrades: load("delete_wallet_trades.sql"),
  selectWalletTrades: load("select_wallet_trades.sql"),
  selectWalletMarketResolutions: load("select_wallet_market_resolutions.sql"),
  updateWalletClassification: load("update_wallet_classification.sql"),
  selectAllWalletTrades: load("select_all_wallet_trades.sql"),
  selectResolvedMarkets: load("select_resolved_markets.sql"),
  selectAllMarkets: load("select_all_markets.sql"),
  selectLeaderboardAt: load("select_leaderboard_at.sql"),
  insertBacktestRun: load("insert_backtest_run.sql"),
  insertSimulatedTrade: load("insert_simulated_trade.sql"),
} as const;

export interface LeaderboardSnapshotRow {
  snapshot_date: string;
  window: string;
  sort_by: string;
  rank: number;
  proxy_wallet: string;
  profit_usd: number;
  volume_usd: number;
  source: "live" | "reconstructed";
}

export function insertLeaderboardSnapshot(
  db: Database.Database,
  row: LeaderboardSnapshotRow,
): void {
  db.prepare(SQL.insertLeaderboardSnapshot).run(row);
}

/** Returns true if a new wallet row was inserted (false if it already existed). */
export function upsertWalletSeen(
  db: Database.Database,
  row: { proxy_wallet: string; display_name: string | null },
): boolean {
  return db.prepare(SQL.upsertWalletSeen).run(row).changes > 0;
}

export function selectSyncableWallets(
  db: Database.Database,
): { proxy_wallet: string; last_synced_ts: number | null }[] {
  return db.prepare(SQL.selectSyncableWallets).all() as {
    proxy_wallet: string;
    last_synced_ts: number | null;
  }[];
}

export interface TradeRow {
  transaction_hash: string;
  proxy_wallet: string;
  timestamp: number;
  condition_id: string;
  asset: string;
  outcome_idx: number | null;
  side: string;
  size: number;
  usdc_size: number;
  price: number;
}

/** Returns true if a new trade row was inserted (false if it was a duplicate). */
export function upsertTrade(db: Database.Database, row: TradeRow): boolean {
  return db.prepare(SQL.upsertTrade).run(row).changes > 0;
}

export function updateWalletAfterSync(
  db: Database.Database,
  row: { proxy_wallet: string; pseudonym: string | null; display_name: string | null },
): void {
  db.prepare(SQL.updateWalletAfterSync).run(row);
}

export function selectConditionIdsNeedingSync(
  db: Database.Database,
  staleBefore: number,
): string[] {
  const rows = db.prepare(SQL.selectConditionIdsNeedingSync).all({ stale_before: staleBefore }) as {
    condition_id: string;
  }[];
  return rows.map((r) => r.condition_id);
}

export interface MarketRow {
  condition_id: string;
  slug: string | null;
  question: string | null;
  event_slug: string | null;
  end_date_ts: number | null;
  closed: number;
  resolved: number;
  resolved_outcome_idx: number | null;
  resolved_outcome_price: number | null;
  outcome_tokens_json: string;
  last_synced_ts: number;
}

export function upsertMarket(db: Database.Database, row: MarketRow): void {
  db.prepare(SQL.upsertMarket).run(row);
}

export interface WalletRow {
  proxy_wallet: string;
  pseudonym: string | null;
  display_name: string | null;
  first_seen_ts: number | null;
  last_synced_ts: number | null;
  classification: string;
  classification_reason: string | null;
  classified_at_ts: number | null;
}

export function selectWallet(db: Database.Database, proxyWallet: string): WalletRow | undefined {
  return db.prepare(SQL.selectWallet).get({ proxy_wallet: proxyWallet }) as WalletRow | undefined;
}

export function deleteWalletTrades(db: Database.Database, proxyWallet: string): void {
  db.prepare(SQL.deleteWalletTrades).run({ proxy_wallet: proxyWallet });
}

export interface WalletTradeRow {
  condition_id: string;
  asset: string;
  side: string;
  size: number;
  usdc_size: number;
  price: number;
  timestamp: number;
  outcome_idx: number | null;
}

export function selectWalletTrades(db: Database.Database, proxyWallet: string): WalletTradeRow[] {
  return db.prepare(SQL.selectWalletTrades).all({ proxy_wallet: proxyWallet }) as WalletTradeRow[];
}

export interface MarketResolutionRow {
  condition_id: string;
  resolved: number;
  end_date_ts: number | null;
  resolved_outcome_idx: number | null;
  resolved_outcome_price: number | null;
}

export function selectWalletMarketResolutions(
  db: Database.Database,
  proxyWallet: string,
): MarketResolutionRow[] {
  return db
    .prepare(SQL.selectWalletMarketResolutions)
    .all({ proxy_wallet: proxyWallet }) as MarketResolutionRow[];
}

export function updateWalletClassification(
  db: Database.Database,
  row: {
    proxy_wallet: string;
    classification: string;
    reason: string;
    classified_at_ts: number;
  },
): void {
  db.prepare(SQL.updateWalletClassification).run(row);
}

export type AllWalletTradeRow = WalletTradeRow & {
  proxy_wallet: string;
  transaction_hash: string;
};

export function selectAllWalletTrades(db: Database.Database): AllWalletTradeRow[] {
  return db.prepare(SQL.selectAllWalletTrades).all() as AllWalletTradeRow[];
}

export function selectResolvedMarkets(db: Database.Database): MarketResolutionRow[] {
  return db.prepare(SQL.selectResolvedMarkets).all() as MarketResolutionRow[];
}

export interface MarketMetaRow {
  condition_id: string;
  slug: string | null;
  question: string | null;
  event_slug: string | null;
  end_date_ts: number | null;
  closed: number;
  resolved: number;
  resolved_outcome_idx: number | null;
  resolved_outcome_price: number | null;
  outcome_tokens_json: string | null;
  last_synced_ts: number | null;
}

export function selectAllMarkets(db: Database.Database): MarketMetaRow[] {
  return db.prepare(SQL.selectAllMarkets).all() as MarketMetaRow[];
}

export function selectLeaderboardAt(
  db: Database.Database,
  params: { date: string; window: string; sort_by: string },
): { proxy_wallet: string; rank: number }[] {
  return db.prepare(SQL.selectLeaderboardAt).all(params) as {
    proxy_wallet: string;
    rank: number;
  }[];
}

export interface BacktestRunRow {
  created_at_ts: number;
  params_json: string;
  eval_start_ts: number;
  eval_end_ts: number;
  n_signals: number;
  n_resolved: number;
  total_pnl_usd: number;
  total_capital_deployed_usd: number;
  roi_pct: number;
  sharpe: number;
  max_dd_pct: number;
  win_rate: number;
}

/** Inserts a backtest run and returns its new id. */
export function insertBacktestRun(db: Database.Database, row: BacktestRunRow): number {
  return Number(db.prepare(SQL.insertBacktestRun).run(row).lastInsertRowid);
}

export interface SimulatedTradeRow {
  backtest_run_id: number;
  source_tx_hash: string;
  source_wallet: string;
  condition_id: string;
  asset: string;
  side: string;
  signal_ts: number;
  fill_ts: number;
  signal_price: number;
  fill_price: number;
  size_usd: number;
  size_shares: number;
  exit_price: number | null;
  pnl_usd: number | null;
  resolved: number;
}

export function insertSimulatedTrade(db: Database.Database, row: SimulatedTradeRow): void {
  db.prepare(SQL.insertSimulatedTrade).run(row);
}
