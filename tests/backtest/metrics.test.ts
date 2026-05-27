import { describe, it, expect } from "vitest";
import { categorize, computeMetrics } from "@/lib/backtest/metrics";
import type { SimulatedTrade } from "@/lib/backtest/types";

const DAY = 86400;

function simTrade(p: Partial<SimulatedTrade>): SimulatedTrade {
  return {
    sourceTxHash: "0xtx",
    sourceWallet: "0xw",
    conditionId: "0xc",
    asset: "a",
    outcomeIdx: 0,
    side: "BUY",
    signalTs: 0,
    fillTs: 0,
    signalPrice: 0.5,
    fillPrice: 0.5,
    sizeUsd: 1000,
    sizeShares: 2000,
    exitPrice: 1,
    exitTs: DAY,
    pnlUsd: 0,
    resolved: true,
    category: "other",
    ...p,
  };
}

describe("categorize", () => {
  it("classifies by keyword, defaulting to other", () => {
    expect(categorize("Will Bitcoin hit $100k?")).toBe("crypto");
    expect(categorize("Lakers vs. Celtics")).toBe("sports");
    expect(categorize("2024 Presidential election winner")).toBe("politics");
    expect(categorize("Will it rain tomorrow")).toBe("other");
    expect(categorize(null)).toBe("other");
  });
});

describe("computeMetrics", () => {
  it("computes ROI, win rate, and splits settled vs paper P&L", () => {
    const trades: SimulatedTrade[] = [
      simTrade({ sourceWallet: "0xa", pnlUsd: 100, resolved: true, exitTs: DAY, category: "crypto" }),
      simTrade({ sourceWallet: "0xa", pnlUsd: -40, resolved: true, exitTs: 2 * DAY, category: "crypto" }),
      simTrade({ sourceWallet: "0xb", pnlUsd: 25, resolved: false, exitTs: null, category: "sports" }),
    ];
    const m = computeMetrics(trades, 0, 3 * DAY);

    expect(m.nSignals).toBe(3);
    expect(m.nResolved).toBe(2);
    expect(m.totalCapitalDeployedUsd).toBe(3000);
    expect(m.totalPnlUsd).toBeCloseTo(85, 6); // 100 - 40 + 25
    expect(m.settledPnlUsd).toBeCloseTo(60, 6); // resolved only
    expect(m.paperPnlUsd).toBeCloseTo(25, 6);
    expect(m.roiPct).toBeCloseTo((85 / 3000) * 100, 6);
    expect(m.winRate).toBeCloseTo(0.5, 6); // 1 of 2 resolved positive
  });

  it("attributes P&L by wallet and by category", () => {
    const trades: SimulatedTrade[] = [
      simTrade({ sourceWallet: "0xa", pnlUsd: 100, category: "crypto" }),
      simTrade({ sourceWallet: "0xb", pnlUsd: 200, category: "sports" }),
      simTrade({ sourceWallet: "0xa", pnlUsd: 50, category: "crypto" }),
    ];
    const m = computeMetrics(trades, 0, DAY);
    expect(m.byWallet[0]).toMatchObject({ wallet: "0xb", pnlUsd: 200, count: 1 });
    expect(m.byWallet[1]).toMatchObject({ wallet: "0xa", pnlUsd: 150, count: 2 });
    const crypto = m.byCategory.find((c) => c.category === "crypto");
    expect(crypto).toMatchObject({ pnlUsd: 150, count: 2 });
  });

  it("reports a drawdown when the equity curve dips", () => {
    const trades: SimulatedTrade[] = [
      simTrade({ pnlUsd: 100, exitTs: DAY, sizeUsd: 1000 }),
      simTrade({ pnlUsd: -300, exitTs: 2 * DAY, sizeUsd: 1000 }),
    ];
    const m = computeMetrics(trades, 0, 3 * DAY);
    // base 2000 → 2100 (peak) → 1800; dd = 300/2100
    expect(m.maxDdPct).toBeCloseTo((300 / 2100) * 100, 4);
  });
});
