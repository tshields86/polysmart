import { config } from "@/lib/config";
import {
  reconstructPositions,
  type MarketResolution,
  type PositionTrade,
  type ReconstructedPosition,
} from "@/lib/backtest/positions";

/**
 * MM / arbitrageur / smart-money classifier (TECHNICAL_SPEC §MM/arb filter).
 * All thresholds are exported here so they can be tuned (and swept) from one
 * place. Only `smart_money` wallets enter the backtest.
 *
 * Rule-ordering note: the spec lists the rules but not their precedence, and
 * "median hold < 30m" (MM) would otherwise subsume the arbitrageur signature.
 * We resolve it as: structural MM signals (huge volume / both-sides) → then
 * the low-margin fast-scalper (arbitrageur) → then the generic fast-flipper
 * (MM) → then smart money. This keeps every label reachable.
 */

export type Classification = "smart_money" | "market_maker" | "arbitrageur" | "unknown";

export interface FilterThresholds {
  mmTradesPerDay: number;
  mmMedianHoldMinutes: number;
  mmBothSidesFraction: number;
  arbCloseMinutes: number;
  arbCloseFraction: number;
  arbMedianPnlUsd: number;
  smartMoneyMinResolvedPositions: number;
  smartMoneyMinWinRate: number;
  /** Win rate is measured on positions held longer than this (hours). */
  smartMoneyWinRateHoldHours: number;
  /** Median position duration must fall within this band (lower, hours). */
  smartMoneyMedianHoldMinHours: number;
  /** Median position duration must fall within this band (upper, days). */
  smartMoneyMedianHoldMaxDays: number;
}

export const DEFAULT_THRESHOLDS: FilterThresholds = {
  mmTradesPerDay: config.filters.mmTradesPerDay,
  mmMedianHoldMinutes: config.filters.mmMedianHoldMinutes,
  mmBothSidesFraction: config.filters.mmBothSidesFraction,
  arbCloseMinutes: config.filters.arbCloseMinutes,
  arbCloseFraction: config.filters.arbCloseFraction,
  arbMedianPnlUsd: config.filters.arbMedianPnlUsd,
  smartMoneyMinResolvedPositions: config.backtest.minResolvedPositions,
  smartMoneyMinWinRate: config.filters.smartMoneyMinWinRate,
  smartMoneyWinRateHoldHours: config.filters.smartMoneyMinHoldHours,
  smartMoneyMedianHoldMinHours: 1, // spec: median duration band is [1h, 14d]
  smartMoneyMedianHoldMaxDays: config.filters.smartMoneyMaxHoldDays,
};

/** Sweep presets. "strict" is the default. "loose" excludes fewer wallets as
 *  MM/arb and lowers the smart-money bar (a wider, noisier watchlist). The
 *  "off" mode skips classification entirely and is handled by the engine. */
export const STRICT_THRESHOLDS: FilterThresholds = DEFAULT_THRESHOLDS;

export const LOOSE_THRESHOLDS: FilterThresholds = {
  mmTradesPerDay: 500,
  mmMedianHoldMinutes: 10,
  mmBothSidesFraction: 0.5,
  arbCloseMinutes: 2,
  arbCloseFraction: 0.8,
  arbMedianPnlUsd: 2,
  smartMoneyMinResolvedPositions: 5,
  smartMoneyMinWinRate: 0.5,
  smartMoneyWinRateHoldHours: 2,
  smartMoneyMedianHoldMinHours: 0.5,
  smartMoneyMedianHoldMaxDays: 30,
};

export interface ClassifyInput {
  trades: PositionTrade[];
  resolutions: Map<string, MarketResolution>;
  thresholds?: FilterThresholds;
}

export interface ClassificationResult {
  classification: Classification;
  reason: string;
}

const HOUR = 3600;
const DAY = 86400;

function median(values: number[]): number {
  if (values.length === 0) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

/** Average trades per active (UTC) day over the most recent N active days. */
function tradesPerActiveDay(trades: PositionTrade[], lastNDays: number): number | null {
  const byDay = new Map<number, number>();
  for (const t of trades) {
    const day = Math.floor(t.timestamp / DAY);
    byDay.set(day, (byDay.get(day) ?? 0) + 1);
  }
  if (byDay.size === 0) return null;
  const days = [...byDay.keys()].sort((a, b) => b - a).slice(0, lastNDays);
  const total = days.reduce((sum, d) => sum + (byDay.get(d) ?? 0), 0);
  return total / days.length;
}

/** Fraction of trades that have a same-market opposite-outcome trade within `windowSec`. */
function bothSidesFraction(trades: PositionTrade[], windowSec: number): number {
  if (trades.length === 0) return 0;
  const byCondition = new Map<string, PositionTrade[]>();
  for (const t of trades) {
    const bucket = byCondition.get(t.conditionId);
    if (bucket) bucket.push(t);
    else byCondition.set(t.conditionId, [t]);
  }
  let flagged = 0;
  for (const t of trades) {
    const peers = byCondition.get(t.conditionId)!;
    const hit = peers.some(
      (o) =>
        o !== t &&
        o.outcomeIdx != null &&
        t.outcomeIdx != null &&
        o.outcomeIdx !== t.outcomeIdx &&
        Math.abs(o.timestamp - t.timestamp) <= windowSec,
    );
    if (hit) flagged += 1;
  }
  return flagged / trades.length;
}

type ClosedPosition = ReconstructedPosition & {
  durationSeconds: number;
  realizedPnlUsd: number;
};

function closedPositions(positions: ReconstructedPosition[]): ClosedPosition[] {
  return positions.filter(
    (p): p is ClosedPosition =>
      p.isClosed && p.durationSeconds != null && p.realizedPnlUsd != null,
  );
}

/** Structural market-maker signals: extreme volume or systematic both-sides quoting. */
function checkStructuralMarketMaker(
  trades: PositionTrade[],
  th: FilterThresholds,
): string | null {
  const perDay = tradesPerActiveDay(trades, 30);
  if (perDay != null && perDay > th.mmTradesPerDay) {
    return `${perDay.toFixed(0)} trades/active-day > ${th.mmTradesPerDay}`;
  }
  const both = bothSidesFraction(trades, HOUR);
  if (both > th.mmBothSidesFraction) {
    return `${(both * 100).toFixed(0)}% of trades hit both outcomes within 1h`;
  }
  return null;
}

/** Low-margin fast scalper: mostly sub-5-minute closes AND tiny median P&L. */
function checkArbitrageur(closed: ClosedPosition[], th: FilterThresholds): string | null {
  if (closed.length === 0) return null;
  const fastFraction =
    closed.filter((p) => p.durationSeconds <= th.arbCloseMinutes * 60).length / closed.length;
  const medianPnl = median(closed.map((p) => p.realizedPnlUsd));
  if (fastFraction > th.arbCloseFraction && medianPnl < th.arbMedianPnlUsd) {
    return `${(fastFraction * 100).toFixed(0)}% close <${th.arbCloseMinutes}m, median P&L $${medianPnl.toFixed(2)}`;
  }
  return null;
}

/** Generic fast-flipper (median hold under the MM threshold). */
function checkGenericMarketMaker(closed: ClosedPosition[], th: FilterThresholds): string | null {
  if (closed.length === 0) return null;
  const medianMinutes = median(closed.map((p) => p.durationSeconds)) / 60;
  if (medianMinutes < th.mmMedianHoldMinutes) {
    return `median hold ${medianMinutes.toFixed(1)}m < ${th.mmMedianHoldMinutes}m`;
  }
  return null;
}

function checkSmartMoney(
  closed: ClosedPosition[],
  th: FilterThresholds,
): { ok: boolean; reason: string } {
  if (closed.length < th.smartMoneyMinResolvedPositions) {
    return { ok: false, reason: `${closed.length} resolved positions < ${th.smartMoneyMinResolvedPositions}` };
  }
  const longHeld = closed.filter((p) => p.durationSeconds > th.smartMoneyWinRateHoldHours * HOUR);
  if (longHeld.length === 0) {
    return { ok: false, reason: `no positions held > ${th.smartMoneyWinRateHoldHours}h` };
  }
  const winRate = longHeld.filter((p) => p.realizedPnlUsd > 0).length / longHeld.length;
  if (winRate <= th.smartMoneyMinWinRate) {
    return {
      ok: false,
      reason: `win rate ${(winRate * 100).toFixed(0)}% <= ${(th.smartMoneyMinWinRate * 100).toFixed(0)}%`,
    };
  }
  const medianHours = median(closed.map((p) => p.durationSeconds)) / HOUR;
  if (medianHours < th.smartMoneyMedianHoldMinHours) {
    return { ok: false, reason: `median hold ${medianHours.toFixed(1)}h < ${th.smartMoneyMedianHoldMinHours}h` };
  }
  if (medianHours > th.smartMoneyMedianHoldMaxDays * 24) {
    return { ok: false, reason: `median hold ${(medianHours / 24).toFixed(1)}d > ${th.smartMoneyMedianHoldMaxDays}d` };
  }
  return {
    ok: true,
    reason: `win rate ${(winRate * 100).toFixed(0)}% over ${closed.length} resolved positions`,
  };
}

export function classifyWallet(input: ClassifyInput): ClassificationResult {
  const th = input.thresholds ?? DEFAULT_THRESHOLDS;
  if (input.trades.length === 0) return { classification: "unknown", reason: "no trades" };

  const positions = reconstructPositions(input.trades, input.resolutions);
  const closed = closedPositions(positions);

  const structuralMm = checkStructuralMarketMaker(input.trades, th);
  if (structuralMm) return { classification: "market_maker", reason: structuralMm };

  const arb = checkArbitrageur(closed, th);
  if (arb) return { classification: "arbitrageur", reason: arb };

  const genericMm = checkGenericMarketMaker(closed, th);
  if (genericMm) return { classification: "market_maker", reason: genericMm };

  const smart = checkSmartMoney(closed, th);
  if (smart.ok) return { classification: "smart_money", reason: smart.reason };

  return { classification: "unknown", reason: smart.reason };
}
