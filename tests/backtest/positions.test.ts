import { describe, it, expect } from "vitest";
import {
  reconstructPositions,
  type MarketResolution,
  type PositionTrade,
} from "@/lib/backtest/positions";

const C = "0xcond";
const A = "asset-1";

function trade(p: Partial<PositionTrade> & { side: "BUY" | "SELL"; timestamp: number }): PositionTrade {
  return {
    conditionId: C,
    asset: A,
    size: 100,
    usdcSize: 40,
    price: 0.4,
    outcomeIdx: 0,
    ...p,
  };
}

const noResolutions = new Map<string, MarketResolution>();

describe("reconstructPositions", () => {
  it("closes a round trip on the flattening sell", () => {
    const positions = reconstructPositions(
      [
        trade({ side: "BUY", timestamp: 0, usdcSize: 40 }),
        trade({ side: "SELL", timestamp: 3600, usdcSize: 60 }),
      ],
      noResolutions,
    );
    expect(positions).toHaveLength(1);
    const p = positions[0];
    expect(p.closeReason).toBe("sell");
    expect(p.durationSeconds).toBe(3600);
    expect(p.realizedPnlUsd).toBeCloseTo(20, 6);
    expect(p.isClosed).toBe(true);
  });

  it("closes a held position at resolution (winning outcome)", () => {
    const resolutions = new Map<string, MarketResolution>([
      [C, { resolved: true, endDateTs: 86400, resolvedOutcomeIdx: 0, resolvedOutcomePrice: 1 }],
    ]);
    const positions = reconstructPositions(
      [trade({ side: "BUY", timestamp: 0, usdcSize: 40, outcomeIdx: 0 })],
      resolutions,
    );
    const p = positions[0];
    expect(p.closeReason).toBe("resolution");
    expect(p.durationSeconds).toBe(86400);
    expect(p.realizedPnlUsd).toBeCloseTo(60, 6); // payoff 100 - cost 40
  });

  it("closes a held position at resolution (losing outcome → payoff 0)", () => {
    const resolutions = new Map<string, MarketResolution>([
      [C, { resolved: true, endDateTs: 86400, resolvedOutcomeIdx: 1, resolvedOutcomePrice: 1 }],
    ]);
    const positions = reconstructPositions(
      [trade({ side: "BUY", timestamp: 0, usdcSize: 40, outcomeIdx: 0 })],
      resolutions,
    );
    expect(positions[0].realizedPnlUsd).toBeCloseTo(-40, 6);
  });

  it("handles a partial sell then hold to resolution", () => {
    const resolutions = new Map<string, MarketResolution>([
      [C, { resolved: true, endDateTs: 200000, resolvedOutcomeIdx: 0, resolvedOutcomePrice: 1 }],
    ]);
    const positions = reconstructPositions(
      [
        trade({ side: "BUY", timestamp: 0, size: 100, usdcSize: 40 }),
        trade({ side: "SELL", timestamp: 1000, size: 40, usdcSize: 20 }),
      ],
      resolutions,
    );
    expect(positions).toHaveLength(1);
    const p = positions[0];
    expect(p.closeReason).toBe("resolution");
    // proceeds = 20 (sell) + 60 (payoff on remaining 60 shares) = 80; cost 40
    expect(p.realizedPnlUsd).toBeCloseTo(40, 6);
  });

  it("leaves a held position in an unresolved market open", () => {
    const positions = reconstructPositions(
      [trade({ side: "BUY", timestamp: 0 })],
      noResolutions,
    );
    expect(positions[0].isClosed).toBe(false);
    expect(positions[0].realizedPnlUsd).toBeNull();
    expect(positions[0].durationSeconds).toBeNull();
  });

  it("splits repeated open/close cycles on the same asset into separate positions", () => {
    const positions = reconstructPositions(
      [
        trade({ side: "BUY", timestamp: 0, usdcSize: 40 }),
        trade({ side: "SELL", timestamp: 100, usdcSize: 50 }),
        trade({ side: "BUY", timestamp: 1000, usdcSize: 30 }),
        trade({ side: "SELL", timestamp: 1100, usdcSize: 35 }),
      ],
      noResolutions,
    );
    expect(positions).toHaveLength(2);
    expect(positions.every((p) => p.isClosed)).toBe(true);
  });
});
