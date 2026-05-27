import { describe, it, expect } from "vitest";
import { applySlippage, slippagePenalty } from "@/lib/backtest/slippage";

describe("slippagePenalty", () => {
  it("selects the bucket by position size", () => {
    expect(slippagePenalty(500)).toBe(0.005);
    expect(slippagePenalty(1_000)).toBe(0.01); // boundary is exclusive on the lower bucket
    expect(slippagePenalty(5_000)).toBe(0.01);
    expect(slippagePenalty(25_000)).toBe(0.02);
    expect(slippagePenalty(100_000)).toBe(0.05);
  });
});

describe("applySlippage", () => {
  it("hurts the trader: adds on BUY, subtracts on SELL", () => {
    expect(applySlippage(0.5, "BUY", 500)).toBeCloseTo(0.505, 6);
    expect(applySlippage(0.5, "SELL", 500)).toBeCloseTo(0.495, 6);
  });

  it("clamps into (0, 1)", () => {
    expect(applySlippage(0.999, "BUY", 100_000)).toBeLessThan(1);
    expect(applySlippage(0.001, "SELL", 100_000)).toBeGreaterThan(0);
  });
});
