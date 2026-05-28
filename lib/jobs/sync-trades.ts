import type Database from "better-sqlite3";
import { isEntrypoint } from "@/lib/cli";
import { getDb } from "@/lib/db/client";
import { upsertTrade, upsertWalletSeen, type TradeRow } from "@/lib/db/queries";
import { dataFetcher, RateLimitedFetcher } from "@/lib/polymarket/fetcher";
import { getTrades } from "@/lib/polymarket/data";
import type { Trade } from "@/lib/polymarket/types";

/**
 * sync:trades (optional) — pulls trades over a USD threshold across all wallets
 * for "biggest trade" sanity views. Registers the trading wallets (so they get
 * picked up by sync:wallets) and stores the rows. Not required for the core
 * backtest. NOTE: /trades has no usdcSize, so cash is derived as size * price.
 */

const DEFAULT_MIN_USD = 10_000;

export interface SyncTradesOptions {
  db?: Database.Database;
  fetcher?: RateLimitedFetcher;
  minUsd?: number;
  start?: number;
  end?: number;
  limit?: number;
}

export interface SyncTradesSummary {
  tradesSeen: number;
  tradesInserted: number;
  newWallets: number;
}

function toTradeRow(trade: Trade): TradeRow {
  return {
    transaction_hash: trade.transactionHash,
    proxy_wallet: trade.proxyWallet.toLowerCase(),
    timestamp: trade.timestamp,
    condition_id: trade.conditionId,
    asset: trade.asset,
    outcome_idx: trade.outcomeIndex,
    side: trade.side,
    size: trade.size,
    usdc_size: trade.size * trade.price, // /trades omits usdcSize
    price: trade.price,
  };
}

export async function syncTrades(opts: SyncTradesOptions = {}): Promise<SyncTradesSummary> {
  const db = opts.db ?? getDb();
  const fetcher = opts.fetcher ?? dataFetcher;
  const minUsd = opts.minUsd ?? DEFAULT_MIN_USD;

  const trades = await getTrades(
    { filterType: "CASH", filterAmount: minUsd, start: opts.start, end: opts.end, limit: opts.limit },
    fetcher,
  );

  let tradesInserted = 0;
  let newWallets = 0;
  db.transaction(() => {
    for (const trade of trades) {
      const wallet = trade.proxyWallet.toLowerCase();
      if (upsertWalletSeen(db, { proxy_wallet: wallet, display_name: trade.name ?? null })) {
        newWallets += 1;
      }
      if (upsertTrade(db, toTradeRow(trade))) tradesInserted += 1;
    }
  })();

  return { tradesSeen: trades.length, tradesInserted, newWallets };
}

if (isEntrypoint(import.meta.url)) {
  console.log("sync:trades — fetching trades over the USD threshold…");
  syncTrades()
    .then((s) =>
      console.log(
        `Done: ${s.tradesSeen} trades seen, ${s.tradesInserted} inserted, ${s.newWallets} new wallets`,
      ),
    )
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
