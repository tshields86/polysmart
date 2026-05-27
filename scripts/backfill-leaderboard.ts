import { isEntrypoint } from "@/lib/cli";
import { getDb } from "@/lib/db/client";
import { backfillLeaderboards } from "@/lib/backtest/backfill";

/**
 * backfill:leaderboard — reconstructs historical leaderboard snapshots from
 * synced trades. Run once after the historical pull; the backtester reads the
 * resulting snapshots. See lib/backtest/backfill.ts for the honesty constraints.
 *
 *   npm run backfill:leaderboard -- --from 2024-01-01 --to 2025-06-01 \
 *     [--step-days 7] [--window-days 30] [--top 500]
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
      "usage: npm run backfill:leaderboard -- --from YYYY-MM-DD --to YYYY-MM-DD " +
        "[--step-days N] [--window-days N] [--top N]",
    );
    process.exit(1);
  }

  const stepDays = argValue("step-days");
  const windowDays = argValue("window-days");
  const top = argValue("top");

  const summary = backfillLeaderboards({
    db: getDb(),
    fromTs: dateToTs(from),
    toTs: dateToTs(to),
    stepSeconds: stepDays ? Number(stepDays) * DAY : undefined,
    windowSeconds: windowDays ? Number(windowDays) * DAY : undefined,
    windowLabel: windowDays ? `${windowDays}d` : undefined,
    topN: top ? Number(top) : undefined,
    log: (m) => console.log(m),
  });

  console.log(
    `Done: ${summary.snapshots} snapshots, ${summary.rows} rows (source=reconstructed)`,
  );
}

if (isEntrypoint(import.meta.url)) main();
