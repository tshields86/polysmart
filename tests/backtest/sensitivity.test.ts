import path from "node:path";
import Database from "better-sqlite3";
import { describe, it, expect } from "vitest";
import { runMigrations } from "@/lib/db/migrate";
import { insertLeaderboardSnapshot, upsertMarket, upsertTrade } from "@/lib/db/queries";
import {
  buildGrid,
  runSweep,
  summarizeSensitivity,
  type SweepResult,
} from "@/lib/backtest/sensitivity";

const MIGRATIONS_DIR = path.join(process.cwd(), "lib/db/migrations");
const DAY = 86400;
const BASE = 1_700_000_000;

function resultsFrom(roiOf: (cell: SweepResult["cell"]) => number): SweepResult[] {
  return buildGrid().map((cell) => ({
    cell,
    roiPct: roiOf(cell),
    sharpe: 0,
    maxDdPct: 0,
    winRate: 0,
    nSignals: 0,
    nResolved: 0,
  }));
}

describe("buildGrid", () => {
  it("enumerates the full 4×3×3×3 grid uniquely", () => {
    const grid = buildGrid();
    expect(grid).toHaveLength(108);
    const keys = new Set(grid.map((c) => `${c.lagMinutes}|${c.sizeUsd}|${c.watchlistSize}|${c.mmFilter}`));
    expect(keys.size).toBe(108);
  });
});

describe("summarizeSensitivity", () => {
  it("holds on all four buckets when every cell is profitable", () => {
    const s = summarizeSensitivity(resultsFrom(() => 5));
    expect(s.bucketsHeld).toBe(4);
    expect(s.robust).toBe(true);
  });

  it("fails only the dimension whose level turns negative", () => {
    // Only the mm=off cells lose; other dimensions average over all mm modes.
    const s = summarizeSensitivity(resultsFrom((c) => (c.mmFilter === "off" ? -10 : 10)));
    const mm = s.dimensions.find((d) => d.dimension === "mmFilter")!;
    expect(mm.holds).toBe(false);
    expect(s.dimensions.filter((d) => d.dimension !== "mmFilter").every((d) => d.holds)).toBe(true);
    expect(s.bucketsHeld).toBe(3);
    expect(s.robust).toBe(true); // ≥3/4
  });

  it("is not robust when the strategy loses everywhere", () => {
    const s = summarizeSensitivity(resultsFrom(() => -5));
    expect(s.bucketsHeld).toBe(0);
    expect(s.robust).toBe(false);
  });
});

describe("runSweep", () => {
  it("runs all 108 cells; the MM-filter mode changes the watchlist", () => {
    const db = new Database(":memory:");
    runMigrations(db, { migrationsDir: MIGRATIONS_DIR });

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
    // W1 buys M1 after T; a later observation lets any lag (5–60m) find a fill price.
    upsertTrade(db, {
      transaction_hash: "0xt1",
      proxy_wallet: "0xw1",
      timestamp: BASE + 1 * DAY,
      condition_id: "0xm1",
      asset: "a1",
      outcome_idx: 0,
      side: "BUY",
      size: 100,
      usdc_size: 50,
      price: 0.5,
    });
    upsertTrade(db, {
      transaction_hash: "0xt2",
      proxy_wallet: "0xw2",
      timestamp: BASE + 1 * DAY + 61 * 60,
      condition_id: "0xm1",
      asset: "a1",
      outcome_idx: 0,
      side: "BUY",
      size: 100,
      usdc_size: 50,
      price: 0.5,
    });
    upsertMarket(db, {
      condition_id: "0xm1",
      slug: "m1",
      question: "m1",
      event_slug: null,
      end_date_ts: BASE + 10 * DAY,
      closed: 1,
      resolved: 1,
      resolved_outcome_idx: 0,
      resolved_outcome_price: 1,
      outcome_tokens_json: "[]",
      last_synced_ts: BASE + 10 * DAY,
    });

    const results = runSweep(
      db,
      {
        evalStartTs: BASE,
        evalEndTs: BASE + 60 * DAY,
        rebalanceSeconds: 60 * DAY,
        leaderboardWindow: "30d",
        allowSourceExit: false,
      },
      { persist: false },
    );

    expect(results).toHaveLength(108);
    // mm=off skips classification → W1 is copied (1 position after no-pyramiding).
    expect(results.filter((r) => r.cell.mmFilter === "off").every((r) => r.nSignals === 1)).toBe(true);
    // strict/loose → W1 has no pre-T history → not smart → no signals.
    expect(results.filter((r) => r.cell.mmFilter !== "off").every((r) => r.nSignals === 0)).toBe(true);
  });
});
