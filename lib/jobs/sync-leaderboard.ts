import type Database from "better-sqlite3";
import { isEntrypoint } from "@/lib/cli";
import { getDb } from "@/lib/db/client";
import { insertLeaderboardSnapshot, upsertWalletSeen } from "@/lib/db/queries";
import { dataFetcher, RateLimitedFetcher } from "@/lib/polymarket/fetcher";
import {
  getLeaderboard,
  type LeaderboardSort,
  type LeaderboardWindow,
} from "@/lib/polymarket/data";

/**
 * sync:leaderboard — captures today's leaderboard so walk-forward evaluation
 * can ask "who led as of date T?". Upserts snapshot rows and registers any
 * newly-seen wallets as `unknown` for later classification. Idempotent.
 */

interface LeaderboardPair {
  window: LeaderboardWindow;
  sortBy: LeaderboardSort;
}

// Phase 1 tracks profit only (TECHNICAL_SPEC §sync:leaderboard).
const DEFAULT_PAIRS: LeaderboardPair[] = [
  { window: "30d", sortBy: "profit" },
  { window: "7d", sortBy: "profit" },
  { window: "all", sortBy: "profit" },
];

export interface SyncLeaderboardOptions {
  db?: Database.Database;
  fetcher?: RateLimitedFetcher;
  /** Snapshot date, YYYY-MM-DD UTC. Defaults to today. */
  date?: string;
  pairs?: LeaderboardPair[];
  limit?: number;
}

export interface SyncLeaderboardSummary {
  date: string;
  rows: number;
  newWallets: number;
}

export async function syncLeaderboard(
  opts: SyncLeaderboardOptions = {},
): Promise<SyncLeaderboardSummary> {
  const db = opts.db ?? getDb();
  const fetcher = opts.fetcher ?? dataFetcher;
  const date = opts.date ?? new Date().toISOString().slice(0, 10);
  const pairs = opts.pairs ?? DEFAULT_PAIRS;
  const limit = opts.limit ?? 500;

  let rows = 0;
  let newWallets = 0;

  for (const { window, sortBy } of pairs) {
    const entries = await getLeaderboard({ window, sortBy, limit }, fetcher);
    db.transaction(() => {
      for (const entry of entries) {
        const wallet = entry.proxyWallet.toLowerCase();
        insertLeaderboardSnapshot(db, {
          snapshot_date: date,
          window,
          sort_by: sortBy,
          rank: entry.rank,
          proxy_wallet: wallet,
          profit_usd: entry.pnl,
          volume_usd: entry.vol,
          source: "live",
        });
        rows += 1;
        if (upsertWalletSeen(db, { proxy_wallet: wallet, display_name: entry.userName ?? null })) {
          newWallets += 1;
        }
      }
    })();
    console.log(`leaderboard ${window}/${sortBy}: ${entries.length} entries`);
  }

  return { date, rows, newWallets };
}

if (isEntrypoint(import.meta.url)) {
  syncLeaderboard()
    .then((s) => console.log(`Done: ${s.rows} rows, ${s.newWallets} new wallets for ${s.date}`))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
