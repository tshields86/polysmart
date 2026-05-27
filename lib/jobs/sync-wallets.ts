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
const PROGRESS_EVERY = 2000; // log a progress line every N activities pulled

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
  let index = 0;
  console.log(`sync:wallets — ${wallets.length} wallet(s) to process`);

  for (const { proxy_wallet, last_synced_ts } of wallets) {
    index += 1;
    let pulled = 0;
    let nextMark = PROGRESS_EVERY;
    let pending: TradeRow[] = [];
    let latestName: string | null = null;
    let latestPseudonym: string | null = null;
    console.log(`[${index}/${wallets.length}] ${proxy_wallet}: syncing${last_synced_ts ? ` since ${new Date(last_synced_ts * 1000).toISOString().slice(0, 10)}` : " (full history)"}…`);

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
      pulled += 1;
      if (pending.length >= BATCH_SIZE) flush();
      if (pulled >= nextMark) {
        console.log(`    …${pulled} activities pulled`);
        nextMark += PROGRESS_EVERY;
      }
    }
    flush();

    updateWalletAfterSync(db, {
      proxy_wallet,
      pseudonym: latestPseudonym,
      display_name: latestName,
    });
    const { classification } = classifyStoredWallet(db, proxy_wallet);
    console.log(`[${index}/${wallets.length}] ${proxy_wallet}: ${pulled} activities → ${classification}`);
  }

  return { walletsProcessed: wallets.length, tradesInserted };
}

if (isEntrypoint(import.meta.url)) {
  // --limit N caps how many wallets are synced (the full pull can be very large).
  const limitArg = getArg("limit");
  let walletLimit: number | undefined;
  if (limitArg !== undefined) {
    walletLimit = Number(limitArg);
    if (!Number.isInteger(walletLimit) || walletLimit <= 0) {
      console.error(`--limit must be a positive integer (got "${limitArg}"). Omit it to sync all wallets.`);
      process.exit(1);
    }
  }
  syncWallets({ walletLimit })
    .then((s) =>
      console.log(`Done: ${s.walletsProcessed} wallets, ${s.tradesInserted} new trades`),
    )
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
