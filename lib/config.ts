/**
 * Typed, env-driven configuration. Single source of truth for tunables.
 * Filter thresholds live here (mirrored from TECHNICAL_SPEC §MM/arb filter)
 * so they can be swept from one place.
 */
export const config = {
  db: {
    path: process.env.DB_PATH ?? "data/polysmart.db",
  },
  polymarket: {
    gammaBaseUrl: "https://gamma-api.polymarket.com",
    dataBaseUrl: "https://data-api.polymarket.com",
    maxReqPerSec: 25,
  },
  watchlist: {
    leaderboardWindow: "30d" as const,
    sortBy: "profit" as const,
    size: 100,
  },
  backtest: {
    lagSeconds: 15 * 60,
    positionSizeUsd: 1000,
    rebalanceDays: 7,
    minResolvedPositions: 10,
    allowSourceExit: false,
  },
  filters: {
    mmTradesPerDay: 200,
    mmMedianHoldMinutes: 30,
    mmBothSidesFraction: 0.3,
    arbCloseMinutes: 5,
    arbCloseFraction: 0.6,
    arbMedianPnlUsd: 5,
    smartMoneyMinWinRate: 0.55,
    smartMoneyMinHoldHours: 4,
    smartMoneyMaxHoldDays: 14,
  },
  cron: {
    // Phase 2 only — guards the not-yet-built /api/cron/* routes.
    secret: process.env.CRON_SECRET,
  },
} as const;

export type Config = typeof config;
