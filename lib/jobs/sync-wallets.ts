import type Database from "better-sqlite3";
import { getArg, isEntrypoint } from "@/lib/cli";
import { getDb } from "@/lib/db/client";
import {
  selectSyncableWallets,
  updateWalletAfterSync,
  upsertTrade,
  type TradeRow,
} from "@/lib/db/queries";
import { dataFetcher, RateLimitedFetcher } from "@/lib/polymarket/fetcher";
import { iterateActivity } from "@/lib/polymarket/data";
import type { ActivityItem } from "@/lib/polymarket/types";
import { classifyStoredWallet } from "@/lib/backtest/classify-wallets";

/**
 * sync:wallets — for each non-excluded wallet, pulls /activity since its sync
 * cursor and upserts trade rows in batches, then recomputes the cursor and
 * re-runs the classifier. First sync of a wallet can be thousands of trades,
 * so we commit in batches of 500 (TECHNICAL_SPEC §sync:wallets).
 *
 * Classification is most accurate once sync:markets has run (it needs market
 * resolution state); it degrades gracefully otherwise. Re-run classify:all
 * after a markets sync to refresh.
 */

const BATCH_SIZE = 500;

export interface SyncWalletsOptions {
  db?: Database.Database;
  fetcher?: RateLimitedFetcher;
  /** Cap the number of wallets processed in one run (dev convenience). */
  walletLimit?: number;
}

export interface SyncWalletsSummary {
  walletsProcessed: number;
  tradesInserted: number;
}

function toTradeRow(wallet: string, item: ActivityItem): TradeRow {
  return {
    transaction_hash: item.transactionHash,
    proxy_wallet: wallet,
    timestamp: item.timestamp,
    condition_id: item.conditionId,
    asset: item.asset,
    outcome_idx: item.outcomeIndex,
    side: item.side,
    size: item.size,
    usdc_size: item.usdcSize,
    price: item.price,
  };
}

export async function syncWallets(opts: SyncWalletsOptions = {}): Promise<SyncWalletsSummary> {
  const db = opts.db ?? getDb();
  const fetcher = opts.fetcher ?? dataFetcher;

  let wallets = selectSyncableWallets(db);
  if (opts.walletLimit !== undefined) wallets = wallets.slice(0, opts.walletLimit);

  let tradesInserted = 0;

  for (const { proxy_wallet, last_synced_ts } of wallets) {
    let pending: TradeRow[] = [];
    let latestName: string | null = null;
    let latestPseudonym: string | null = null;

    const flush = () => {
      if (pending.length === 0) return;
      const batch = pending;
      pending = [];
      db.transaction(() => {
        for (const row of batch) if (upsertTrade(db, row)) tradesInserted += 1;
      })();
    };

    for await (const item of iterateActivity(
      { user: proxy_wallet, start: last_synced_ts ?? undefined },
      fetcher,
    )) {
      latestName = item.name ?? latestName;
      latestPseudonym = item.pseudonym ?? latestPseudonym;
      pending.push(toTradeRow(proxy_wallet, item));
      if (pending.length >= BATCH_SIZE) flush();
    }
    flush();

    updateWalletAfterSync(db, {
      proxy_wallet,
      pseudonym: latestPseudonym,
      display_name: latestName,
    });
    const { classification } = classifyStoredWallet(db, proxy_wallet);
    console.log(`wallet ${proxy_wallet}: synced (${classification})`);
  }

  return { walletsProcessed: wallets.length, tradesInserted };
}

if (isEntrypoint(import.meta.url)) {
  // --limit N caps how many wallets are synced (the full pull can be very large).
  const limit = getArg("limit");
  syncWallets({ walletLimit: limit ? Number(limit) : undefined })
    .then((s) =>
      console.log(`Done: ${s.walletsProcessed} wallets, ${s.tradesInserted} new trades`),
    )
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
