import { isEntrypoint } from "@/lib/cli";
import { getDb } from "@/lib/db/client";
import { config } from "@/lib/config";
import { runSweep, summarizeSensitivity } from "@/lib/backtest/sensitivity";

/**
 * backtest:sensitivity — runs the 108-cell sweep and prints a robustness
 * summary against the TASK.md decision criterion.
 *
 *   npm run backtest:sensitivity -- --from 2024-01-01 --to 2025-06-01 \
 *     [--rebalance-days 7] [--window 30d]
 */

const DAY = 86400;

function argValue(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
function dateToTs(date: string): number {
  const ms = Date.parse(date);
  if (!Number.isFinite(ms)) throw new Error(`Invalid date: ${date}`);
  return Math.floor(ms / 1000);
}

function main(): void {
  const from = argValue("from");
  const to = argValue("to");
  if (!from || !to) {
    console.error(
      "usage: npm run backtest:sensitivity -- --from YYYY-MM-DD --to YYYY-MM-DD " +
        "[--rebalance-days N] [--window 30d]",
    );
    process.exit(1);
  }
  const rebalanceDays = argValue("rebalance-days");
  const window = argValue("window") ?? config.watchlist.leaderboardWindow;

  const sweepId = `sweep-${Date.now()}`;
  const results = runSweep(
    getDb(),
    {
      evalStartTs: dateToTs(from),
      evalEndTs: dateToTs(to),
      rebalanceSeconds: (rebalanceDays ? Number(rebalanceDays) : config.backtest.rebalanceDays) * DAY,
      leaderboardWindow: window,
      allowSourceExit: config.backtest.allowSourceExit,
    },
    { sweepId, log: (m) => console.log(m) },
  );

  const summary = summarizeSensitivity(results);
  console.log(`\n=== Sensitivity summary (sweep ${sweepId}, ${results.length} runs) ===`);
  for (const dim of summary.dimensions) {
    const levels = dim.levels.map((l) => `${l.label}:${l.meanRoiPct.toFixed(1)}%`).join("  ");
    console.log(`  ${dim.dimension.padEnd(10)} ${dim.holds ? "HOLDS " : "fails "} ${levels}`);
  }
  console.log(`\nBuckets held: ${summary.bucketsHeld}/4 → ${summary.robust ? "ROBUST (≥3/4)" : "NOT robust"}`);
  console.log(
    "NOTE: robustness is necessary, not sufficient — the universe selection bias " +
      "in reconstructed leaderboards still caps how strong a 'yes' this supports.\n",
  );
}

if (isEntrypoint(import.meta.url)) main();
