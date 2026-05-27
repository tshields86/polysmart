import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { describe, it, expect } from "vitest";
import { runMigrations } from "@/lib/db/migrate";
import { RateLimitedFetcher } from "@/lib/polymarket/fetcher";
import { upsertTrade } from "@/lib/db/queries";
import { syncLeaderboard } from "@/lib/jobs/sync-leaderboard";
import { syncWallets, sampleTradesPerDay } from "@/lib/jobs/sync-wallets";
import type { ActivityItem } from "@/lib/polymarket/types";
import { syncMarkets } from "@/lib/jobs/sync-markets";
import { syncTrades } from "@/lib/jobs/sync-trades";

const MIGRATIONS_DIR = path.join(process.cwd(), "lib/db/migrations");
const FIXTURES = path.join(process.cwd(), "tests/fixtures/polymarket");

function freshDb(): Database.Database {
  const db = new Database(":memory:");
  runMigrations(db, { migrationsDir: MIGRATIONS_DIR });
  return db;
}

function loadFixture(name: string): unknown {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES, `${name}.json`), "utf8"));
}

/** A fetcher returning a fixed body (or handler(url) result) for every request. */
function stubFetcher(handler: unknown | ((url: string) => unknown)): RateLimitedFetcher {
  return new RateLimitedFetcher({
    baseUrl: "https://example.test",
    maxReqPerSec: Infinity,
    sleepImpl: () => Promise.resolve(),
    fetchImpl: (async (url: string) => {
      const body = typeof handler === "function" ? (handler as (u: string) => unknown)(url) : handler;
      return new Response(JSON.stringify(body), { status: 200 });
    }) as unknown as typeof fetch,
  });
}

/** 500 activity items spanning `spanSeconds`, newest first (DESC). */
function fastPage(wallet: string, spanSeconds: number): ActivityItem[] {
  const step = spanSeconds / 500;
  return Array.from({ length: 500 }, (_, i): ActivityItem => ({
    proxyWallet: wallet,
    timestamp: Math.round(1_700_000_000 - i * step),
    conditionId: "0xc",
    type: "TRADE",
    asset: `${i}`,
    side: "BUY",
    size: 1,
    usdcSize: 1,
    price: 0.5,
    outcomeIndex: 0,
    transactionHash: `0x${i}`,
  }));
}

const count = (db: Database.Database, table: string): number =>
  (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

describe("syncLeaderboard", () => {
  it("writes a snapshot per (pair × entry) and registers new wallets once", async () => {
    const db = freshDb();
    const summary = await syncLeaderboard({
      db,
      fetcher: stubFetcher(loadFixture("data-leaderboard")),
      date: "2026-05-27",
    });

    // 2 entries × 3 default pairs (30d/7d/all, all profit)
    expect(summary.rows).toBe(6);
    expect(count(db, "leaderboard_snapshots")).toBe(6);
    // same 2 wallets across pairs → inserted once
    expect(summary.newWallets).toBe(2);
    expect(count(db, "wallets")).toBe(2);

    const top = db
      .prepare(
        `SELECT proxy_wallet, profit_usd FROM leaderboard_snapshots
         WHERE snapshot_date=? AND "window"='30d' AND sort_by='profit' AND rank=1`,
      )
      .get("2026-05-27") as { proxy_wallet: string; profit_usd: number };
    expect(top.proxy_wallet).toBe("0x9495425feeb0c250accb89275c97587011b19a27");
    expect(top.profit_usd).toBeCloseTo(578935.196, 2);
  });

  it("is idempotent — re-running does not duplicate snapshots", async () => {
    const db = freshDb();
    const fetcher = stubFetcher(loadFixture("data-leaderboard"));
    await syncLeaderboard({ db, fetcher, date: "2026-05-27" });
    await syncLeaderboard({ db, fetcher, date: "2026-05-27" });
    expect(count(db, "leaderboard_snapshots")).toBe(6);
  });
});

describe("syncWallets", () => {
  it("pulls activity into trades and advances the wallet's sync cursor", async () => {
    const db = freshDb();
    const wallet = "0x9495425feeb0c250accb89275c97587011b19a27";
    db.prepare("INSERT INTO wallets (proxy_wallet) VALUES (?)").run(wallet);

    const summary = await syncWallets({ db, fetcher: stubFetcher(loadFixture("data-activity")) });

    expect(summary.tradesInserted).toBe(1);
    const trade = db.prepare("SELECT * FROM trades").get() as {
      proxy_wallet: string;
      usdc_size: number;
      asset: string;
      side: string;
    };
    expect(trade.proxy_wallet).toBe(wallet);
    expect(trade.usdc_size).toBeCloseTo(15.867, 3);
    expect(typeof trade.asset).toBe("string");

    const row = db
      .prepare("SELECT first_seen_ts, last_synced_ts, pseudonym FROM wallets WHERE proxy_wallet=?")
      .get(wallet) as { first_seen_ts: number; last_synced_ts: number; pseudonym: string };
    expect(row.last_synced_ts).toBe(1779895852);
    expect(row.first_seen_ts).toBe(1779895852);
    expect(row.pseudonym).toBe("Distant-Traditionalism");
  });

  it("respects walletLimit", async () => {
    const db = freshDb();
    db.prepare("INSERT INTO wallets (proxy_wallet) VALUES ('0xa'),('0xb'),('0xc')").run();
    const summary = await syncWallets({ db, fetcher: stubFetcher([]), walletLimit: 1 });
    expect(summary.walletsProcessed).toBe(1);
  });

  it("pre-screens a high-frequency wallet as a bot without a full pull", async () => {
    const db = freshDb();
    db.prepare("INSERT INTO wallets (proxy_wallet) VALUES ('0xbot')").run();
    // 500 trades over ~8 hours → ~1500/day → well past the 500/day bar.
    const summary = await syncWallets({ db, fetcher: stubFetcher(fastPage("0xbot", 8 * 3600)) });

    expect(summary.prescreenedBots).toBe(1);
    expect(summary.walletsProcessed).toBe(0);
    expect(count(db, "trades")).toBe(0); // nothing pulled
    const w = db
      .prepare("SELECT classification, classification_reason FROM wallets WHERE proxy_wallet='0xbot'")
      .get() as { classification: string; classification_reason: string };
    expect(w.classification).toBe("excluded");
    expect(w.classification_reason).toMatch(/pre-screen/);
  });

  it("aborts mid-pull when a bot slips the recent-only pre-screen", async () => {
    const db = freshDb();
    db.prepare("INSERT INTO wallets (proxy_wallet) VALUES ('0xsneaky')").run();

    // Newest 500 spread over 5 days (calm → passes pre-screen at 500/day bar),
    // then a dense backlog packed into ~1.5h (the historical bot behavior).
    const BASE = 1_700_000_000;
    const recent = Array.from({ length: 500 }, (_, i): ActivityItem => ({
      proxyWallet: "0xsneaky",
      timestamp: BASE - Math.round((i * 5 * 86400) / 500),
      conditionId: "0xc",
      type: "TRADE",
      asset: `r${i}`,
      side: "BUY",
      size: 1,
      usdcSize: 1,
      price: 0.5,
      outcomeIndex: 0,
      transactionHash: `0xr${i}`,
    }));
    const backlog = Array.from({ length: 5000 }, (_, j): ActivityItem => ({
      proxyWallet: "0xsneaky",
      timestamp: BASE - 5 * 86400 - j,
      conditionId: "0xc",
      type: "TRADE",
      asset: `b${j}`,
      side: "BUY",
      size: 1,
      usdcSize: 1,
      price: 0.5,
      outcomeIndex: 0,
      transactionHash: `0xb${j}`,
    }));
    const all = [...recent, ...backlog]; // DESC by timestamp
    const fetcher = stubFetcher((url: string) => {
      const params = new URL(url).searchParams;
      const end = params.get("end");
      const offset = Number(params.get("offset") ?? "0");
      const filtered = end == null ? all : all.filter((x) => x.timestamp <= Number(end));
      return filtered.slice(offset, offset + 500);
    });

    const summary = await syncWallets({ db, fetcher });
    expect(summary.prescreenedBots).toBe(1); // caught by the running-rate backstop
    expect(summary.walletsProcessed).toBe(0);
    expect(count(db, "trades")).toBe(0); // partial pull discarded
    const w = db
      .prepare("SELECT classification, classification_reason FROM wallets WHERE proxy_wallet='0xsneaky'")
      .get() as { classification: string; classification_reason: string };
    expect(w.classification).toBe("excluded");
    expect(w.classification_reason).toMatch(/aborted/);
  });

  it("does a full pull when pre-screen is disabled", async () => {
    const db = freshDb();
    db.prepare("INSERT INTO wallets (proxy_wallet) VALUES ('0xbot')").run();
    const items = fastPage("0xbot", 8 * 3600);
    const fetcher = stubFetcher((url: string) => {
      const offset = Number(new URL(url).searchParams.get("offset") ?? "0");
      return items.slice(offset, offset + 500);
    });
    const summary = await syncWallets({ db, fetcher, prescreen: false });
    expect(summary.prescreenedBots).toBe(0);
    expect(summary.walletsProcessed).toBe(1);
    expect(count(db, "trades")).toBe(500);
  });
});

describe("sampleTradesPerDay", () => {
  it("reflects trading rate from a page sample", () => {
    expect(sampleTradesPerDay(fastPage("0xw", 8 * 3600))).toBeGreaterThan(1000);
    expect(sampleTradesPerDay(fastPage("0xw", 100 * 86400))).toBeLessThan(10);
    expect(sampleTradesPerDay([])).toBe(0);
  });
});

describe("syncMarkets", () => {
  it("caches referenced markets and derives resolution from outcomePrices", async () => {
    const db = freshDb();
    // A trade referencing the fixture market's condition_id makes it "needed".
    const conditionId = "0xe3b423dfad8c22ff75c9899c4e8176f628cf4ad4caa00481764d320e7415f7a9";
    upsertTrade(db, {
      transaction_hash: "0xtx",
      proxy_wallet: "0xwallet",
      timestamp: 1600000000,
      condition_id: conditionId,
      asset: "123",
      outcome_idx: 0,
      side: "BUY",
      size: 10,
      usdc_size: 5,
      price: 0.5,
    });

    const summary = await syncMarkets({
      db,
      fetcher: stubFetcher(loadFixture("gamma-markets")),
      now: 1700000000,
    });
    expect(summary.upserted).toBe(1);

    const market = db.prepare("SELECT * FROM markets WHERE condition_id=?").get(conditionId) as {
      resolved: number;
      resolved_outcome_idx: number;
      resolved_outcome_price: number;
      closed: number;
      event_slug: string;
      outcome_tokens_json: string;
    };
    expect(market.closed).toBe(1);
    expect(market.resolved).toBe(1);
    // outcomes ["Yes","No"], prices ["0","1"] → "No" (idx 1) won at 1.0
    expect(market.resolved_outcome_idx).toBe(1);
    expect(market.resolved_outcome_price).toBe(1);
    const tokens = JSON.parse(market.outcome_tokens_json) as { asset: string; outcome: string }[];
    expect(tokens[1].outcome).toBe("No");
    expect(typeof tokens[0].asset).toBe("string");
  });

  it("does not re-fetch resolved markets on a second run", async () => {
    const db = freshDb();
    const conditionId = "0xe3b423dfad8c22ff75c9899c4e8176f628cf4ad4caa00481764d320e7415f7a9";
    upsertTrade(db, {
      transaction_hash: "0xtx",
      proxy_wallet: "0xwallet",
      timestamp: 1600000000,
      condition_id: conditionId,
      asset: "123",
      outcome_idx: 0,
      side: "BUY",
      size: 10,
      usdc_size: 5,
      price: 0.5,
    });
    const fetcher = stubFetcher(loadFixture("gamma-markets"));
    await syncMarkets({ db, fetcher, now: 1700000000 });
    const second = await syncMarkets({ db, fetcher, now: 1700000000 });
    expect(second.requested).toBe(0); // resolved → excluded from the needs-sync set
  });
});

describe("syncTrades", () => {
  it("registers wallets and stores big trades, deriving usdc_size", async () => {
    const db = freshDb();
    const summary = await syncTrades({
      db,
      fetcher: stubFetcher(loadFixture("data-trades")),
      minUsd: 1,
    });
    expect(summary.tradesSeen).toBe(1);
    expect(summary.tradesInserted).toBe(1);
    expect(summary.newWallets).toBe(1);

    const trade = db.prepare("SELECT proxy_wallet, usdc_size FROM trades").get() as {
      proxy_wallet: string;
      usdc_size: number;
    };
    expect(trade.proxy_wallet).toBe("0x66dfd64c66d5c00cbbe9e0a5943c5d42ec0363a9");
    expect(trade.usdc_size).toBeCloseTo(5.15625 * 0.96, 5);
  });
});
