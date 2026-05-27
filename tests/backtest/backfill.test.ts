import path from "node:path";
import Database from "better-sqlite3";
import { describe, it, expect } from "vitest";
import { runMigrations } from "@/lib/db/migrate";
import { upsertMarket, upsertTrade, type TradeRow } from "@/lib/db/queries";
import { backfillLeaderboards } from "@/lib/backtest/backfill";

const MIGRATIONS_DIR = path.join(process.cwd(), "lib/db/migrations");
const DAY = 86400;
const BASE = Math.floor(Date.parse("2025-01-01T00:00:00Z") / 1000);
const day = (d: number) => BASE + d * DAY;

function freshDb(): Database.Database {
  const db = new Database(":memory:");
  runMigrations(db, { migrationsDir: MIGRATIONS_DIR });
  return db;
}

function addBuy(db: Database.Database, wallet: string, conditionId: string, ts: number, usd: number): void {
  const row: TradeRow = {
    transaction_hash: `${wallet}-${conditionId}`,
    proxy_wallet: wallet,
    timestamp: ts,
    condition_id: conditionId,
    asset: `${conditionId}-token0`,
    outcome_idx: 0,
    side: "BUY",
    size: 100,
    usdc_size: usd,
    price: usd / 100,
  };
  upsertTrade(db, row);
}

function addResolvedMarket(db: Database.Database, conditionId: string, endTs: number): void {
  upsertMarket(db, {
    condition_id: conditionId,
    slug: conditionId,
    question: conditionId,
    event_slug: null,
    end_date_ts: endTs,
    closed: 1,
    resolved: 1,
    resolved_outcome_idx: 0, // outcome 0 wins
    resolved_outcome_price: 1,
    outcome_tokens_json: "[]",
    last_synced_ts: endTs,
  });
}

function rank1(db: Database.Database, date: string): { proxy_wallet: string; profit_usd: number; source: string } {
  return db
    .prepare(
      `SELECT proxy_wallet, profit_usd, source FROM leaderboard_snapshots
       WHERE snapshot_date=? AND sort_by='profit' AND rank=1`,
    )
    .get(date) as { proxy_wallet: string; profit_usd: number; source: string };
}

describe("backfillLeaderboards", () => {
  it("ranks by realized profit as of T, leaking no future resolutions", () => {
    const db = freshDb();
    // W1's market resolves on day 10 (a $60 win); W2's resolves on day 5 (a $50 win).
    addBuy(db, "0xw1", "0xm1", day(0), 40);
    addResolvedMarket(db, "0xm1", day(10));
    addBuy(db, "0xw2", "0xm2", day(1), 50);
    addResolvedMarket(db, "0xm2", day(5));

    const summary = backfillLeaderboards({
      db,
      fromTs: day(7),
      toTs: day(14),
      stepSeconds: 7 * DAY,
      windowSeconds: 30 * DAY,
    });

    expect(summary.snapshots).toBe(2);
    expect(summary.rows).toBe(4); // 2 wallets × 2 snapshots

    // As of day 7: only W2's market has resolved → W2 leads, W1 shows $0 (no leak).
    const d7 = rank1(db, "2025-01-08");
    expect(d7.proxy_wallet).toBe("0xw2");
    expect(d7.profit_usd).toBeCloseTo(50, 6);
    expect(d7.source).toBe("reconstructed");
    const w1AtD7 = db
      .prepare(
        `SELECT profit_usd FROM leaderboard_snapshots
         WHERE snapshot_date='2025-01-08' AND proxy_wallet='0xw1'`,
      )
      .get() as { profit_usd: number };
    expect(w1AtD7.profit_usd).toBeCloseTo(0, 6);

    // As of day 14: both resolved → W1's $60 win now leads.
    const d14 = rank1(db, "2025-01-15");
    expect(d14.proxy_wallet).toBe("0xw1");
    expect(d14.profit_usd).toBeCloseTo(60, 6);
  });
});
