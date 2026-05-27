import { describe, it, expect } from "vitest";
import { classifyWallet } from "@/lib/backtest/filters";
import type { MarketResolution, PositionTrade } from "@/lib/backtest/positions";

const DAY = 86400;
const noResolutions = new Map<string, MarketResolution>();

/** A buy→sell round trip on its own asset, with controllable duration and P&L. */
function roundTrip(
  i: number,
  openTs: number,
  durationSec: number,
  costUsd: number,
  proceedsUsd: number,
  outcomeIdx = 0,
): PositionTrade[] {
  const base = { conditionId: `0xc${i}`, asset: `a${i}`, size: 100, price: 0.5, outcomeIdx };
  return [
    { ...base, side: "BUY", usdcSize: costUsd, timestamp: openTs },
    { ...base, side: "SELL", usdcSize: proceedsUsd, timestamp: openTs + durationSec },
  ];
}

/** A buy held to resolution; wins iff outcomeIdx === winnerIdx. */
function heldToResolution(
  i: number,
  openTs: number,
  durationSec: number,
  costUsd: number,
  outcomeIdx: number,
  winnerIdx: number,
): { trades: PositionTrade[]; resolution: [string, MarketResolution] } {
  const conditionId = `0xc${i}`;
  return {
    trades: [
      {
        conditionId,
        asset: `a${i}`,
        side: "BUY",
        size: 100,
        usdcSize: costUsd,
        price: costUsd / 100,
        timestamp: openTs,
        outcomeIdx,
      },
    ],
    resolution: [
      conditionId,
      { resolved: true, endDateTs: openTs + durationSec, resolvedOutcomeIdx: winnerIdx, resolvedOutcomePrice: 1 },
    ],
  };
}

describe("classifyWallet", () => {
  it("returns unknown for no trades", () => {
    expect(classifyWallet({ trades: [], resolutions: noResolutions }).classification).toBe("unknown");
  });

  it("flags a market_maker by extreme trade volume per active day", () => {
    const trades: PositionTrade[] = [];
    for (let i = 0; i < 250; i++) {
      trades.push({
        conditionId: "0xc",
        asset: "a",
        side: "BUY",
        size: 1,
        usdcSize: 1,
        price: 0.5,
        timestamp: 1000 + i, // all the same UTC day
        outcomeIdx: 0,
      });
    }
    expect(classifyWallet({ trades, resolutions: noResolutions }).classification).toBe("market_maker");
  });

  it("flags a market_maker by quoting both outcomes within an hour", () => {
    const trades: PositionTrade[] = [];
    for (let i = 0; i < 10; i++) {
      trades.push({
        conditionId: "0xc",
        asset: i % 2 === 0 ? "yes" : "no",
        side: "BUY",
        size: 10,
        usdcSize: 5,
        price: 0.5,
        timestamp: 1000 + i * 60,
        outcomeIdx: i % 2, // alternating outcomes, all within ~10 min
      });
    }
    expect(classifyWallet({ trades, resolutions: noResolutions }).classification).toBe("market_maker");
  });

  it("flags an arbitrageur: mostly sub-5-min closes with tiny margins", () => {
    const trades: PositionTrade[] = [];
    for (let i = 0; i < 10; i++) {
      // 60s duration, $1 profit each, spread to keep trades/day low
      trades.push(...roundTrip(i, i * 600, 60, 50, 51));
    }
    expect(classifyWallet({ trades, resolutions: noResolutions }).classification).toBe("arbitrageur");
  });

  it("flags a generic market_maker: fast median hold but healthy margins", () => {
    const trades: PositionTrade[] = [];
    for (let i = 0; i < 10; i++) {
      // 10-minute holds (not arb-fast), $50 profit each
      trades.push(...roundTrip(i, i * 3600, 600, 50, 100));
    }
    expect(classifyWallet({ trades, resolutions: noResolutions }).classification).toBe("market_maker");
  });

  it("identifies smart_money: ≥10 resolution-closed wins, sensible durations", () => {
    const trades: PositionTrade[] = [];
    const resolutions = new Map<string, MarketResolution>();
    for (let i = 0; i < 12; i++) {
      const { trades: t, resolution } = heldToResolution(i, i * 3 * DAY, 2 * DAY, 40, 0, 0);
      trades.push(...t);
      resolutions.set(resolution[0], resolution[1]);
    }
    const result = classifyWallet({ trades, resolutions });
    expect(result.classification).toBe("smart_money");
  });

  it("returns unknown when there are too few resolved positions", () => {
    const trades: PositionTrade[] = [];
    const resolutions = new Map<string, MarketResolution>();
    for (let i = 0; i < 3; i++) {
      const { trades: t, resolution } = heldToResolution(i, i * 3 * DAY, 2 * DAY, 40, 0, 0);
      trades.push(...t);
      resolutions.set(resolution[0], resolution[1]);
    }
    expect(classifyWallet({ trades, resolutions }).classification).toBe("unknown");
  });

  it("does not call a losing wallet smart_money (win rate too low)", () => {
    const trades: PositionTrade[] = [];
    const resolutions = new Map<string, MarketResolution>();
    for (let i = 0; i < 12; i++) {
      // outcomeIdx 0 but winner 1 → all losses
      const { trades: t, resolution } = heldToResolution(i, i * 3 * DAY, 2 * DAY, 40, 0, 1);
      trades.push(...t);
      resolutions.set(resolution[0], resolution[1]);
    }
    expect(classifyWallet({ trades, resolutions }).classification).not.toBe("smart_money");
  });
});
