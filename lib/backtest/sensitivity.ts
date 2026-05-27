import type Database from "better-sqlite3";
import { LOOSE_THRESHOLDS, STRICT_THRESHOLDS } from "@/lib/backtest/filters";
import { runBacktest } from "@/lib/backtest/engine";
import type { BacktestParams, MmFilterMode } from "@/lib/backtest/types";

/**
 * Sensitivity sweep (TECHNICAL_SPEC §Sensitivity sweep). Runs the engine across
 * the 4×3×3×3 = 108-cell grid and reports whether the conclusion holds as each
 * dimension varies — the TASK.md "holds across ≥3 of 4 buckets" criterion.
 */

const MINUTE = 60;

export const SWEEP_LAGS_MIN = [5, 15, 30, 60];
export const SWEEP_SIZES_USD = [250, 1000, 5000];
export const SWEEP_WATCHLIST_SIZES = [20, 100, 500];
export const SWEEP_MM_MODES: MmFilterMode[] = ["strict", "loose", "off"];

export interface SweepCell {
  lagMinutes: number;
  sizeUsd: number;
  watchlistSize: number;
  mmFilter: MmFilterMode;
}

export interface SweepResult {
  cell: SweepCell;
  roiPct: number;
  sharpe: number;
  maxDdPct: number;
  winRate: number;
  nSignals: number;
  nResolved: number;
}

export function buildGrid(): SweepCell[] {
  const cells: SweepCell[] = [];
  for (const lagMinutes of SWEEP_LAGS_MIN) {
    for (const sizeUsd of SWEEP_SIZES_USD) {
      for (const watchlistSize of SWEEP_WATCHLIST_SIZES) {
        for (const mmFilter of SWEEP_MM_MODES) {
          cells.push({ lagMinutes, sizeUsd, watchlistSize, mmFilter });
        }
      }
    }
  }
  return cells;
}

export function thresholdsForMode(mode: MmFilterMode) {
  return mode === "loose" ? LOOSE_THRESHOLDS : STRICT_THRESHOLDS;
}

/** Fixed parameters shared across every cell (the eval window etc.). */
export type SweepBaseParams = Pick<
  BacktestParams,
  "evalStartTs" | "evalEndTs" | "rebalanceSeconds" | "leaderboardWindow" | "allowSourceExit"
>;

export function runSweep(
  db: Database.Database,
  base: SweepBaseParams,
  opts: { persist?: boolean; sweepId?: string; log?: (msg: string) => void } = {},
): SweepResult[] {
  const persist = opts.persist ?? true;
  const sweepId = opts.sweepId ?? `sweep-${Date.now()}`;
  const log = opts.log ?? (() => {});
  const grid = buildGrid();

  const results: SweepResult[] = [];
  grid.forEach((cell, i) => {
    const params: BacktestParams = {
      ...base,
      lagSeconds: cell.lagMinutes * MINUTE,
      positionSizeUsd: cell.sizeUsd,
      watchlistSize: cell.watchlistSize,
      mmFilterMode: cell.mmFilter,
      thresholds: thresholdsForMode(cell.mmFilter),
    };
    const { metrics } = runBacktest(db, params, { persist, meta: { sweepId, cell } });
    results.push({
      cell,
      roiPct: metrics.roiPct,
      sharpe: metrics.sharpe,
      maxDdPct: metrics.maxDdPct,
      winRate: metrics.winRate,
      nSignals: metrics.nSignals,
      nResolved: metrics.nResolved,
    });
    log(`[${i + 1}/${grid.length}] lag=${cell.lagMinutes}m size=$${cell.sizeUsd} N=${cell.watchlistSize} mm=${cell.mmFilter} → ROI ${metrics.roiPct.toFixed(1)}%`);
  });

  return results;
}

export interface DimensionLevel {
  label: string;
  meanRoiPct: number;
  positive: boolean;
}

export interface DimensionSummary {
  dimension: string;
  levels: DimensionLevel[];
  /** True when mean ROI is positive at every level (the conclusion doesn't flip). */
  holds: boolean;
}

export interface SensitivitySummary {
  dimensions: DimensionSummary[];
  bucketsHeld: number;
  robust: boolean; // ≥3 of 4 buckets hold
}

function mean(xs: number[]): number {
  return xs.length === 0 ? 0 : xs.reduce((s, x) => s + x, 0) / xs.length;
}

function summarizeDimension<T>(
  dimension: string,
  results: SweepResult[],
  levels: T[],
  pick: (cell: SweepCell) => T,
  label: (level: T) => string,
): DimensionSummary {
  const dimLevels = levels.map((level) => {
    const roi = mean(results.filter((r) => pick(r.cell) === level).map((r) => r.roiPct));
    return { label: label(level), meanRoiPct: roi, positive: roi > 0 };
  });
  return { dimension, levels: dimLevels, holds: dimLevels.every((l) => l.positive) };
}

/**
 * Per-dimension robustness: for each swept dimension, the mean ROI at each
 * level (averaged over all other cells). A dimension "holds" if mean ROI is
 * positive at every level. ≥3 of 4 holding ⇒ robust.
 */
export function summarizeSensitivity(results: SweepResult[]): SensitivitySummary {
  const dimensions = [
    summarizeDimension("lag", results, SWEEP_LAGS_MIN, (c) => c.lagMinutes, (l) => `${l}m`),
    summarizeDimension("size", results, SWEEP_SIZES_USD, (c) => c.sizeUsd, (l) => `$${l}`),
    summarizeDimension("watchlist", results, SWEEP_WATCHLIST_SIZES, (c) => c.watchlistSize, (l) => `N=${l}`),
    summarizeDimension("mmFilter", results, SWEEP_MM_MODES, (c) => c.mmFilter, (l) => l),
  ];
  const bucketsHeld = dimensions.filter((d) => d.holds).length;
  return { dimensions, bucketsHeld, robust: bucketsHeld >= 3 };
}
