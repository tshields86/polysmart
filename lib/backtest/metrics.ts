import type {
  BacktestMetrics,
  CategoryPnl,
  EquityPoint,
  SimulatedTrade,
  WalletPnl,
} from "@/lib/backtest/types";

/**
 * Backtest metrics. Honesty choices (documented because they're modeling
 * decisions, not facts):
 *   - ROI % = total P&L ÷ total capital deployed (sum of position sizes).
 *   - The equity curve is REALIZED only: each resolved trade's P&L is booked on
 *     its exit day; unresolved (paper) P&L is reported separately, not curved.
 *   - Daily return = Δequity / prior equity, with equity = capital base + cum
 *     realized P&L. Sharpe = mean ÷ std × √365 over all calendar days in range.
 *   - Win rate is resolved-only.
 */

const DAY = 86400;

const CATEGORY_KEYWORDS: { category: string; patterns: RegExp }[] = [
  { category: "crypto", patterns: /\b(bitcoin|btc|ethereum|eth|solana|sol|crypto|doge|xrp|memecoin)\b/i },
  { category: "sports", patterns: /\b(nba|nfl|mlb|nhl|epl|ufc|soccer|football|basketball|baseball|vs\.?|o\/u|match|game)\b/i },
  { category: "politics", patterns: /\b(election|president|presidential|senate|congress|governor|vote|poll|primary|biden|trump|democrat|republican)\b/i },
];

/** Approximate event category from a market's question/slug (heuristic, flagged). */
export function categorize(text: string | null | undefined): string {
  if (!text) return "other";
  for (const { category, patterns } of CATEGORY_KEYWORDS) {
    if (patterns.test(text)) return category;
  }
  return "other";
}

function mean(xs: number[]): number {
  return xs.length === 0 ? 0 : xs.reduce((s, x) => s + x, 0) / xs.length;
}

function stddev(xs: number[]): number {
  if (xs.length === 0) return 0;
  const m = mean(xs);
  return Math.sqrt(mean(xs.map((x) => (x - m) ** 2)));
}

/** Daily realized-equity curve over [evalStartTs, evalEndTs]. */
function buildEquityCurve(
  resolved: SimulatedTrade[],
  evalStartTs: number,
  evalEndTs: number,
  capitalBase: number,
): EquityPoint[] {
  const pnlByDay = new Map<number, number>();
  for (const t of resolved) {
    if (t.exitTs == null || t.pnlUsd == null) continue;
    const day = Math.floor(t.exitTs / DAY);
    pnlByDay.set(day, (pnlByDay.get(day) ?? 0) + t.pnlUsd);
  }

  const firstDay = Math.floor(evalStartTs / DAY);
  const lastDay = Math.floor(evalEndTs / DAY);
  const curve: EquityPoint[] = [];
  let cum = 0;
  for (let day = firstDay; day <= lastDay; day++) {
    cum += pnlByDay.get(day) ?? 0;
    curve.push({ dayTs: day * DAY, equity: capitalBase + cum });
  }
  return curve;
}

function sharpe(curve: EquityPoint[]): number {
  if (curve.length < 2) return 0;
  const returns: number[] = [];
  for (let i = 1; i < curve.length; i++) {
    const prev = curve[i - 1].equity;
    if (prev > 0) returns.push((curve[i].equity - prev) / prev);
  }
  const sd = stddev(returns);
  return sd > 0 ? (mean(returns) / sd) * Math.sqrt(365) : 0;
}

function maxDrawdownPct(curve: EquityPoint[]): number {
  let peak = -Infinity;
  let maxDd = 0;
  for (const { equity } of curve) {
    if (equity > peak) peak = equity;
    if (peak > 0) {
      const dd = (peak - equity) / peak;
      if (dd > maxDd) maxDd = dd;
    }
  }
  return maxDd * 100;
}

function groupByWallet(trades: SimulatedTrade[]): WalletPnl[] {
  const map = new Map<string, WalletPnl>();
  for (const t of trades) {
    const entry = map.get(t.sourceWallet) ?? { wallet: t.sourceWallet, pnlUsd: 0, count: 0 };
    entry.pnlUsd += t.pnlUsd ?? 0;
    entry.count += 1;
    map.set(t.sourceWallet, entry);
  }
  return [...map.values()].sort((a, b) => b.pnlUsd - a.pnlUsd);
}

function groupByCategory(trades: SimulatedTrade[]): CategoryPnl[] {
  const map = new Map<string, CategoryPnl>();
  for (const t of trades) {
    const entry = map.get(t.category) ?? { category: t.category, pnlUsd: 0, count: 0 };
    entry.pnlUsd += t.pnlUsd ?? 0;
    entry.count += 1;
    map.set(t.category, entry);
  }
  return [...map.values()].sort((a, b) => b.pnlUsd - a.pnlUsd);
}

export function computeMetrics(
  trades: SimulatedTrade[],
  evalStartTs: number,
  evalEndTs: number,
): BacktestMetrics {
  const resolved = trades.filter((t) => t.resolved);
  const totalPnl = trades.reduce((s, t) => s + (t.pnlUsd ?? 0), 0);
  const settledPnl = resolved.reduce((s, t) => s + (t.pnlUsd ?? 0), 0);
  const totalCapital = trades.reduce((s, t) => s + t.sizeUsd, 0);
  const capitalBase = totalCapital > 0 ? totalCapital : 1;

  const equityCurve = buildEquityCurve(resolved, evalStartTs, evalEndTs, capitalBase);
  const wins = resolved.filter((t) => (t.pnlUsd ?? 0) > 0).length;

  return {
    nSignals: trades.length,
    nResolved: resolved.length,
    totalPnlUsd: totalPnl,
    settledPnlUsd: settledPnl,
    paperPnlUsd: totalPnl - settledPnl,
    totalCapitalDeployedUsd: totalCapital,
    roiPct: totalCapital > 0 ? (totalPnl / totalCapital) * 100 : 0,
    sharpe: sharpe(equityCurve),
    maxDdPct: maxDrawdownPct(equityCurve),
    winRate: resolved.length > 0 ? wins / resolved.length : 0,
    byWallet: groupByWallet(trades),
    byCategory: groupByCategory(trades),
    equityCurve,
  };
}
