import type { FilterThresholds } from "@/lib/backtest/filters";

/** How the MM/arb filter is applied when building a watchlist. */
export type MmFilterMode = "strict" | "loose" | "off";

export interface BacktestParams {
  evalStartTs: number;
  evalEndTs: number;
  /** Rebalance period P, seconds. */
  rebalanceSeconds: number;
  /** Fill lag applied to every copied signal, seconds. */
  lagSeconds: number;
  /** Fixed USD size per copied position. */
  positionSizeUsd: number;
  /** Max wallets in the watchlist (top N after smart-money filtering). */
  watchlistSize: number;
  /** Leaderboard window to read snapshots from. */
  leaderboardWindow: string;
  /** Whether/how to filter the leaderboard to smart-money as of T. */
  mmFilterMode: MmFilterMode;
  /** Thresholds used when mmFilterMode !== "off". */
  thresholds: FilterThresholds;
  /** Exit when the source wallet exits the same position (else hold to resolution). */
  allowSourceExit: boolean;
}

/** One copied trade and its (eventually computed) exit. */
export interface SimulatedTrade {
  sourceTxHash: string;
  sourceWallet: string;
  conditionId: string;
  asset: string;
  outcomeIdx: number | null;
  side: "BUY" | "SELL";
  signalTs: number;
  fillTs: number;
  signalPrice: number;
  fillPrice: number;
  sizeUsd: number;
  sizeShares: number;
  exitPrice: number | null;
  exitTs: number | null;
  pnlUsd: number | null;
  resolved: boolean;
  category: string;
}

export interface WalletPnl {
  wallet: string;
  pnlUsd: number;
  count: number;
}

export interface CategoryPnl {
  category: string;
  pnlUsd: number;
  count: number;
}

export interface EquityPoint {
  dayTs: number;
  equity: number;
}

export interface BacktestMetrics {
  nSignals: number;
  nResolved: number;
  totalPnlUsd: number;
  settledPnlUsd: number;
  paperPnlUsd: number;
  totalCapitalDeployedUsd: number;
  roiPct: number;
  sharpe: number;
  maxDdPct: number;
  winRate: number;
  byWallet: WalletPnl[];
  byCategory: CategoryPnl[];
  equityCurve: EquityPoint[];
}
