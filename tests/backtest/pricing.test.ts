import { describe, it, expect } from "vitest";
import { priceAtTime, type PricePoint } from "@/lib/backtest/pricing";

const points: PricePoint[] = [
  { timestamp: 1000, price: 0.4 },
  { timestamp: 2000, price: 0.5 },
  { timestamp: 5000, price: 0.8 },
];

describe("priceAtTime", () => {
  it("returns null for no observations", () => {
    expect(priceAtTime([], 1234)).toBeNull();
  });

  it("uses the nearest at/after trade within the window", () => {
    expect(priceAtTime(points, 1500)).toBe(0.5); // next trade at 2000
    expect(priceAtTime(points, 2000)).toBe(0.5); // exact match counts as at/after
  });

  it("interpolates when the next trade is beyond the window", () => {
    // ts=3500 between 2000 (0.5) and 5000 (0.8); next trade 5000 is 1500s away (>3600? no)
    // make the gap exceed the window by using a tight window
    const v = priceAtTime(points, 3500, 60);
    // before=2000(0.5), after=5000(0.8), frac=(3500-2000)/3000=0.5 → 0.65
    expect(v).toBeCloseTo(0.65, 6);
  });

  it("returns null past the last trade with no later observation", () => {
    expect(priceAtTime(points, 9000, 60)).toBeNull();
  });

  it("returns null before the first trade when the next is beyond the window", () => {
    expect(priceAtTime(points, 0, 60)).toBeNull();
  });
});
