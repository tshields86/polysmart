import path from "node:path";
import Database from "better-sqlite3";
import { describe, it, expect } from "vitest";
import { runMigrations } from "@/lib/db/migrate";
import {
  insertLeaderboardSnapshot,
  upsertMarket,
  upsertTrade,
  type TradeRow,
} from "@/lib/db/queries";
import { runBacktest, paramsFromConfig } from "@/lib/backtest/engine";

const MIGRATIONS_DIR = path.join(process.cwd(), "lib/db/migrations");
const DAY = 86400;
const BASE = 1_700_000_000;

function freshDb(): Database.Database {
  const db = new Database(":memory:");
  runMigrations(db, { migrationsDir: MIGRATIONS_DIR });
  return db;
}

function addTrade(db: Database.Database, p: Partial<TradeRow> & { transaction_hash: string }): void {
  upsertTrade(db, {
    proxy_wallet: "0xw1",
    timestamp: BASE,
    condition_id: "0xm1",
    asset: "a1",
    outcome_idx: 0,
    side: "BUY",
    size: 100,
    usdc_size: 50,
    price: 0.5,
    ...p,
  });
}

function addMarket(
  db: Database.Database,
  conditionId: string,
  endTs: number,
  winnerIdx: number,
): void {
  upsertMarket(db, {
    condition_id: conditionId,
    slug: conditionId,
    question: conditionId,
    event_slug: null,
    end_date_ts: endTs,
    closed: 1,
    resolved: 1,
    resolved_outcome_idx: winnerIdx,
    resolved_outcome_price: 1,
    outcome_tokens_json: "[]",
    last_synced_ts: endTs,
  });
}

/** W1 leads the board; buys M1 (will win) and M2 (will lose), plus a duplicate M1 buy. */
function seedScenario(db: Database.Database): void {
  insertLeaderboardSnapshot(db, {
    snapshot_date: new Date(BASE * 1000).toISOString().slice(0, 10),
    window: "30d",
    sort_by: "profit",
    rank: 1,
    proxy_wallet: "0xw1",
    profit_usd: 1000,
    volume_usd: 5000,
    source: "reconstructed",
  });

  addTrade(db, { transaction_hash: "0xt1", condition_id: "0xm1", asset: "a1", timestamp: BASE + 1 * DAY, price: 0.5 });
  // duplicate condition → must be skipped (no pyramiding)
  addTrade(db, { transaction_hash: "0xt1b", condition_id: "0xm1", asset: "a1", timestamp: BASE + 3 * DAY, price: 0.5 });
  addTrade(db, { transaction_hash: "0xt2", condition_id: "0xm2", asset: "a2", timestamp: BASE + 2 * DAY, price: 0.6 });

  addMarket(db, "0xm1", BASE + 10 * DAY, 0); // outcome 0 wins → W1's a1 wins
  addMarket(db, "0xm2", BASE + 12 * DAY, 1); // outcome 1 wins → W1's a2 (outcome 0) loses
}

describe("runBacktest", () => {
  it("copies signals, fills with lag+slippage, holds to resolution (hand-checked P&L)", () => {
    const db = freshDb();
    seedScenario(db);

    const params = paramsFromConfig({
      evalStartTs: BASE,
      evalEndTs: BASE + 60 * DAY,
      rebalanceSeconds: 60 * DAY, // single rebalance at T=BASE
      lagSeconds: 0,
      positionSizeUsd: 100, // → 0.5¢ slippage bucket
      mmFilterMode: "off",
    });

    const { runId, metrics, trades } = runBacktest(db, params);

    // No pyramiding: M1 bought twice but copied once.
    expect(metrics.nSignals).toBe(2);
    expect(metrics.nResolved).toBe(2);
    expect(metrics.totalCapitalDeployedUsd).toBe(200);

    // Hand-computed: BUY fill = price + 0.005; shares = 100 / fill.
    const fill1 = 0.5 + 0.005;
    const pnl1 = (1 - fill1) * (100 / fill1); // M1 wins (exit 1.0)
    const fill2 = 0.6 + 0.005;
    const pnl2 = (0 - fill2) * (100 / fill2); // M2 loses (exit 0) → exactly -100
    expect(pnl2).toBeCloseTo(-100, 6);

    const winTrade = trades.find((t) => t.conditionId === "0xm1")!;
    const lossTrade = trades.find((t) => t.conditionId === "0xm2")!;
    expect(winTrade.fillPrice).toBeCloseTo(fill1, 6);
    expect(winTrade.pnlUsd).toBeCloseTo(pnl1, 6);
    expect(lossTrade.pnlUsd).toBeCloseTo(pnl2, 6);

    expect(metrics.totalPnlUsd).toBeCloseTo(pnl1 + pnl2, 6);
    expect(metrics.roiPct).toBeCloseTo(((pnl1 + pnl2) / 200) * 100, 6);
    expect(metrics.winRate).toBeCloseTo(0.5, 6);

    // Persisted.
    expect(runId).not.toBeNull();
    const runCount = (db.prepare("SELECT COUNT(*) n FROM backtest_runs").get() as { n: number }).n;
    const simCount = (db.prepare("SELECT COUNT(*) n FROM simulated_trades").get() as { n: number }).n;
    expect(runCount).toBe(1);
    expect(simCount).toBe(2);
  });

  it("paramsFromConfig ignores undefined overrides (keeps config defaults)", () => {
    const p = paramsFromConfig({
      evalStartTs: 1,
      evalEndTs: 2,
      leaderboardWindow: undefined,
      lagSeconds: undefined,
    });
    expect(p.leaderboardWindow).toBe("30d");
    expect(p.lagSeconds).toBe(15 * 60);
    expect(p.evalStartTs).toBe(1);
  });

  it("filters out non-smart wallets when mmFilterMode is strict", () => {
    const db = freshDb();
    seedScenario(db);

    const params = paramsFromConfig({
      evalStartTs: BASE,
      evalEndTs: BASE + 60 * DAY,
      rebalanceSeconds: 60 * DAY,
      lagSeconds: 0,
      mmFilterMode: "strict",
    });

    const { metrics } = runBacktest(db, params, { persist: false });
    // W1 has no pre-T history (all trades after T) → not smart_money → no signals.
    expect(metrics.nSignals).toBe(0);
  });
});
