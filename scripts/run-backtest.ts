import { isEntrypoint } from "@/lib/cli";
import { getDb } from "@/lib/db/client";
import { paramsFromConfig, runBacktest } from "@/lib/backtest/engine";
import { DEFAULT_THRESHOLDS } from "@/lib/backtest/filters";
import type { MmFilterMode } from "@/lib/backtest/types";

/**
 * backtest — runs one walk-forward backtest and prints a report.
 *
 *   npm run backtest -- --from 2024-01-01 --to 2025-06-01 \
 *     [--lag 15] [--size 1000] [--watchlist 100] [--rebalance-days 7] \
 *     [--window 30d] [--mm-filter strict|loose|off] [--source-exit]
 *
 * --lag is in MINUTES, --size in USD.
 */

const DAY = 86400;

function argValue(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
function hasFlag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}
function dateToTs(date: string): number {
  const ms = Date.parse(date);
  if (!Number.isFinite(ms)) throw new Error(`Invalid date: ${date}`);
  return Math.floor(ms / 1000);
}
function usd(n: number): string {
  return `$${n.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
}

function main(): void {
  const from = argValue("from");
  const to = argValue("to");
  if (!from || !to) {
    console.error(
      "usage: npm run backtest -- --from YYYY-MM-DD --to YYYY-MM-DD " +
        "[--lag MIN] [--size USD] [--watchlist N] [--rebalance-days N] " +
        "[--window 30d] [--mm-filter strict|loose|off] [--source-exit]",
    );
    process.exit(1);
  }

  const lag = argValue("lag");
  const size = argValue("size");
  const watchlist = argValue("watchlist");
  const rebalanceDays = argValue("rebalance-days");
  const window = argValue("window");
  const mmFilter = (argValue("mm-filter") as MmFilterMode | undefined) ?? "strict";

  const params = paramsFromConfig({
    evalStartTs: dateToTs(from),
    evalEndTs: dateToTs(to),
    lagSeconds: lag ? Number(lag) * 60 : undefined,
    positionSizeUsd: size ? Number(size) : undefined,
    watchlistSize: watchlist ? Number(watchlist) : undefined,
    rebalanceSeconds: rebalanceDays ? Number(rebalanceDays) * DAY : undefined,
    leaderboardWindow: window,
    mmFilterMode: mmFilter,
    thresholds: DEFAULT_THRESHOLDS,
    allowSourceExit: hasFlag("source-exit"),
  });

  console.log(`Running walk-forward backtest (${from} → ${to}, rebalance every ${params.rebalanceSeconds / DAY}d)…`);
  const { runId, metrics: m } = runBacktest(getDb(), params, {
    onProgress: ({ step, totalSteps, date, watchlistSize, signalsSoFar }) =>
      console.log(`  [${step}/${totalSteps}] ${date}: watchlist ${watchlistSize}, ${signalsSoFar} signals so far`),
  });

  console.log(`\n=== Backtest run #${runId} (${from} → ${to}) ===`);
  console.log(`signals: ${m.nSignals}  resolved: ${m.nResolved}  capital: ${usd(m.totalCapitalDeployedUsd)}`);
  console.log(`P&L: ${usd(m.totalPnlUsd)}  (settled ${usd(m.settledPnlUsd)}, paper ${usd(m.paperPnlUsd)})`);
  console.log(`ROI: ${m.roiPct.toFixed(2)}%   Sharpe: ${m.sharpe.toFixed(2)}   maxDD: ${m.maxDdPct.toFixed(1)}%   win rate: ${(m.winRate * 100).toFixed(1)}%`);

  console.log("\nTop wallet contributors:");
  for (const w of m.byWallet.slice(0, 10)) {
    console.log(`  ${w.wallet}  ${usd(w.pnlUsd)}  (${w.count} signals)`);
  }
  console.log("\nBy category:");
  for (const c of m.byCategory) {
    console.log(`  ${c.category.padEnd(10)} ${usd(c.pnlUsd)}  (${c.count})`);
  }
  console.log(
    "\nNOTE: historical watchlists use reconstructed leaderboards (realized-only " +
      "profit) and a universe selected on present-day prominence. Read results " +
      "with that bias in mind.\n",
  );
}

if (isEntrypoint(import.meta.url)) main();
