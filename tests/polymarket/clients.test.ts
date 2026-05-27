import fs from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";
import { RateLimitedFetcher } from "@/lib/polymarket/fetcher";
import { getMarkets, getMarketsByConditionIds } from "@/lib/polymarket/gamma";
import {
  getActivity,
  getLeaderboard,
  getPositions,
  getTrades,
  getWalletValue,
} from "@/lib/polymarket/data";

const FIXTURES = path.join(process.cwd(), "tests/fixtures/polymarket");

function loadFixture(name: string): unknown {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES, `${name}.json`), "utf8"));
}

/** A fetcher that returns `body` (or the result of `handler(url)`) for any request. */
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

describe("data client", () => {
  it("parses leaderboard, coercing rank to a number", async () => {
    const entries = await getLeaderboard(
      { window: "30d", sortBy: "profit" },
      stubFetcher(loadFixture("data-leaderboard")),
    );
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({ rank: 1, pnl: 578935.196013405, vol: 838667.217425 });
    expect(typeof entries[0].rank).toBe("number");
  });

  it("parses activity (with usdcSize) and keeps asset as a string", async () => {
    const items = await getActivity(
      { user: "0x9495425feeb0c250accb89275c97587011b19a27" },
      stubFetcher(loadFixture("data-activity")),
    );
    expect(items).toHaveLength(1);
    expect(items[0].usdcSize).toBe(15.867);
    expect(items[0].side).toBe("BUY");
    expect(typeof items[0].asset).toBe("string");
  });

  it("walks every page of activity until a short page", async () => {
    const wallet = "0xabc";
    const makeItem = (i: number) => ({
      proxyWallet: wallet,
      timestamp: 1700000000 + i,
      conditionId: "0xcond",
      type: "TRADE",
      asset: String(i),
      side: "BUY",
      size: 1,
      usdcSize: 1,
      price: 0.5,
      outcomeIndex: 0,
      transactionHash: `0x${i}`,
    });
    const fetcher = stubFetcher((url: string) => {
      const offset = Number(new URL(url).searchParams.get("offset") ?? "0");
      if (offset === 0) return Array.from({ length: 500 }, (_, i) => makeItem(i));
      if (offset === 500) return Array.from({ length: 3 }, (_, i) => makeItem(500 + i));
      return [];
    });

    const items = await getActivity({ user: wallet }, fetcher);
    expect(items).toHaveLength(503);
  });

  it("advances the time window past the offset cap (deep history)", async () => {
    // 1200 items, newest first (descending timestamps). With maxOffset=2 the
    // window advances after each full 500-item page.
    const all = Array.from({ length: 1200 }, (_, i) => ({
      proxyWallet: "0xw",
      timestamp: 1200 - i, // strictly descending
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
    const fetcher = stubFetcher((url: string) => {
      const params = new URL(url).searchParams;
      const end = params.get("end");
      const offset = Number(params.get("offset") ?? "0");
      const filtered = end == null ? all : all.filter((x) => x.timestamp <= Number(end));
      return filtered.slice(offset, offset + 500);
    });

    const items = await getActivity({ user: "0xw" }, fetcher, { maxOffset: 2 });
    expect(items).toHaveLength(1200); // all reached, none duplicated
  });

  it("parses trades (no usdcSize field)", async () => {
    const trades = await getTrades({}, stubFetcher(loadFixture("data-trades")));
    expect(trades).toHaveLength(1);
    expect(trades[0].side).toBe("BUY");
    expect(trades[0]).not.toHaveProperty("usdcSize");
  });

  it("rejects an unpaired filterType / filterAmount (gotcha #3)", async () => {
    await expect(getTrades({ filterType: "CASH" }, stubFetcher([]))).rejects.toThrow(
      /provided together/,
    );
    await expect(getTrades({ filterAmount: 1000 }, stubFetcher([]))).rejects.toThrow(
      /provided together/,
    );
    // both present is fine
    await expect(
      getTrades({ filterType: "CASH", filterAmount: 1000 }, stubFetcher([])),
    ).resolves.toEqual([]);
  });

  it("parses positions including the negativeRisk flag", async () => {
    const positions = await getPositions(
      { user: "0x9495425feeb0c250accb89275c97587011b19a27" },
      stubFetcher(loadFixture("data-positions")),
    );
    expect(positions[0].negativeRisk).toBe(true);
    expect(typeof positions[0].asset).toBe("string");
  });

  it("returns the wallet's total value", async () => {
    const value = await getWalletValue(
      "0x9495425feeb0c250accb89275c97587011b19a27",
      stubFetcher(loadFixture("data-value")),
    );
    expect(value).toBe(201968.1495);
  });
});

describe("gamma client", () => {
  it("parses markets and decodes JSON-encoded-string arrays", async () => {
    const markets = await getMarkets({ closed: true }, stubFetcher(loadFixture("gamma-markets")));
    expect(markets).toHaveLength(1);
    const m = markets[0];
    expect(m.outcomes).toEqual(["Yes", "No"]);
    expect(m.outcomePrices).toEqual(["0", "1"]);
    expect(m.clobTokenIds?.[0]).toBe(
      "53135072462907880191400140706440867753044989936304433583131786753949599718775",
    );
    expect(m.events?.[0]?.slug).toBe("will-joe-biden-get-coronavirus-before-the-election");
  });

  it("returns [] for getMarketsByConditionIds with no ids (no request made)", async () => {
    const result = await getMarketsByConditionIds([], stubFetcher(loadFixture("gamma-markets")));
    expect(result).toEqual([]);
  });
});
