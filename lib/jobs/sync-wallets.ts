import type Database from "better-sqlite3";
import { getArg, isEntrypoint } from "@/lib/cli";
import { getDb } from "@/lib/db/client";
import {
  deleteWalletTrades,
  selectSyncableWallets,
  updateWalletAfterSync,
  updateWalletClassification,
  upsertTrade,
  type TradeRow,
} from "@/lib/db/queries";
import { dataFetcher, RateLimitedFetcher } from "@/lib/polymarket/fetcher";
import { getRecentActivity, iterateActivity } from "@/lib/polymarket/data";
import type { ActivityItem } from "@/lib/polymarket/types";
import { classifyStoredWallet } from "@/lib/backtest/classify-wallets";

/**
 * sync:wallets — for each non-excluded wallet, pulls /activity since its sync
 * cursor and upserts trade rows in batches, then recomputes the cursor and
 * re-runs the classifier. First sync of a wallet can be thousands of trades,
 * so we commit in batches of 500 (TECHNICAL_SPEC §sync:wallets).
 *
 * Pre-screen: before the (expensive) first full pull, one page of recent
 * activity gives the wallet's trading rate. Obvious high-frequency bots are
 * classified market_maker and skipped — no point pulling 180k trades for a
 * wallet the backtest will never copy. Conservative bar so borderline
 * smart-money wallets are never skipped.
 *
 * Classification is most accurate once sync:markets has run (it needs market
 * resolution state); it degrades gracefully otherwise. Re-run classify:all
 * after a markets sync to refresh.
 */

const BATCH_SIZE = 500;
const PROGRESS_EVERY = 2000; // log a progress line every N activities pulled
const PRESCREEN_SAMPLE = 500; // page size that must be full to judge a wallet
const DEFAULT_PRESCREEN_MAX_TRADES_PER_DAY = 500; // well above the 200/day MM line

export interface SyncWalletsOptions {
  db?: Database.Database;
  fetcher?: RateLimitedFetcher;
  /** Cap the number of wallets processed in one run (dev convenience). */
  walletLimit?: number;
  /** Pre-screen and skip obvious bots before a full pull (default true). */
  prescreen?: boolean;
  /** Trades/day above which a wallet is pre-screened out (default 500). */
  prescreenMaxTradesPerDay?: number;
}

export interface SyncWalletsSummary {
  walletsProcessed: number;
  prescreenedBots: number;
  tradesInserted: number;
}

/** Trades/day implied by one newest-first page of activity (DESC by timestamp). */
export function sampleTradesPerDay(page: ActivityItem[]): number {
  if (page.length < 2) return 0;
  const newest = page[0].timestamp;
  const oldest = page[page.length - 1].timestamp;
  const days = Math.max((newest - oldest) / 86400, 1 / 24); // floor at 1h
  return page.length / days;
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
  const prescreen = opts.prescreen ?? true;
  const maxTradesPerDay = opts.prescreenMaxTradesPerDay ?? DEFAULT_PRESCREEN_MAX_TRADES_PER_DAY;

  let wallets = selectSyncableWallets(db);
  if (opts.walletLimit !== undefined) wallets = wallets.slice(0, opts.walletLimit);

  let tradesInserted = 0;
  let walletsProcessed = 0;
  let prescreenedBots = 0;
  let index = 0;
  console.log(`sync:wallets — ${wallets.length} wallet(s) to process`);

  for (const { proxy_wallet, last_synced_ts } of wallets) {
    index += 1;
    const neverSynced = last_synced_ts == null;

    // A confirmed bot is `excluded` (not just market_maker) so future syncs
    // skip it entirely, and its partial pull is discarded.
    const excludeAsBot = (reason: string) => {
      deleteWalletTrades(db, proxy_wallet);
      updateWalletClassification(db, {
        proxy_wallet,
        classification: "excluded",
        reason,
        classified_at_ts: Math.floor(Date.now() / 1000),
      });
      prescreenedBots += 1;
    };

    // Pre-screen: one page reveals the recent trading rate (cheap, 1 request).
    if (prescreen && neverSynced) {
      const sample = await getRecentActivity(proxy_wallet, fetcher, PRESCREEN_SAMPLE);
      const rate = sampleTradesPerDay(sample);
      if (sample.length >= PRESCREEN_SAMPLE && rate > maxTradesPerDay) {
        excludeAsBot(`market-maker pre-screen (~${Math.round(rate)} trades/day), history skipped`);
        console.log(`[${index}/${wallets.length}] ${proxy_wallet}: pre-screened bot ~${Math.round(rate)}/day — skipped`);
        continue;
      }
    }

    let pulled = 0;
    let nextMark = PROGRESS_EVERY;
    let newestTs = 0;
    let oldestTs = 0;
    let abortedRate = 0;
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
      if (pulled === 0) newestTs = item.timestamp;
      oldestTs = item.timestamp;
      latestName = item.name ?? latestName;
      latestPseudonym = item.pseudonym ?? latestPseudonym;
      pending.push(toTradeRow(proxy_wallet, item));
      pulled += 1;
      if (pending.length >= BATCH_SIZE) flush();
      if (pulled >= nextMark) {
        console.log(`    …${pulled} activities pulled`);
        nextMark += PROGRESS_EVERY;
        // Backstop: a bot that slipped the recent-only pre-screen is caught
        // here once the running rate over everything pulled is clearly high.
        if (prescreen && neverSynced && pulled >= PRESCREEN_SAMPLE) {
          const days = Math.max((newestTs - oldestTs) / 86400, 1 / 24);
          const rate = pulled / days;
          if (rate > maxTradesPerDay) {
            abortedRate = rate;
            break;
          }
        }
      }
    }

    if (abortedRate > 0) {
      pending = []; // drop the uncommitted batch
      excludeAsBot(`market-maker (~${Math.round(abortedRate)} trades/day), aborted after ${pulled} activities`);
      console.log(`[${index}/${wallets.length}] ${proxy_wallet}: high-frequency ~${Math.round(abortedRate)}/day — aborted after ${pulled}, skipped`);
      continue;
    }

    flush();
    updateWalletAfterSync(db, {
      proxy_wallet,
      pseudonym: latestPseudonym,
      display_name: latestName,
    });
    const { classification } = classifyStoredWallet(db, proxy_wallet);
    walletsProcessed += 1;
    console.log(`[${index}/${wallets.length}] ${proxy_wallet}: ${pulled} activities → ${classification}`);
  }

  return { walletsProcessed, prescreenedBots, tradesInserted };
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
  const rateArg = getArg("prescreen-rate");
  syncWallets({
    walletLimit,
    prescreen: !process.argv.includes("--no-prescreen"),
    prescreenMaxTradesPerDay: rateArg ? Number(rateArg) : undefined,
  })
    .then((s) =>
      console.log(
        `Done: ${s.walletsProcessed} synced, ${s.prescreenedBots} pre-screened bots, ${s.tradesInserted} new trades`,
      ),
    )
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
