import { isEntrypoint } from "@/lib/cli";
import { getDb } from "@/lib/db/client";

/**
 * stats — a quick snapshot of what's in the local database: trade span, wallet
 * classifications, market resolution, leaderboard snapshots, and backtest runs.
 * Useful for picking a backtest window and sanity-checking a sync.
 */

const day = (ts: number | null) => (ts ? new Date(ts * 1000).toISOString().slice(0, 10) : "—");
const count = (db: ReturnType<typeof getDb>, sql: string): number =>
  (db.prepare(sql).get() as { n: number }).n;

function main(): void {
  const db = getDb();

  const trades = db
    .prepare("SELECT MIN(timestamp) a, MAX(timestamp) b, COUNT(*) n FROM trades")
    .get() as { a: number | null; b: number | null; n: number };
  console.log(`trades: ${trades.n} spanning ${day(trades.a)} → ${day(trades.b)}`);

  console.log(`wallets: ${count(db, "SELECT COUNT(*) n FROM wallets")} total, ` +
    `${count(db, "SELECT COUNT(*) n FROM wallets WHERE last_synced_ts IS NOT NULL")} synced, ` +
    `${count(db, "SELECT COUNT(*) n FROM wallets WHERE classified_at_ts IS NOT NULL")} classified`);
  const byClass = db
    .prepare("SELECT classification, COUNT(*) n FROM wallets WHERE classified_at_ts IS NOT NULL GROUP BY classification ORDER BY n DESC")
    .all() as { classification: string; n: number }[];
  for (const c of byClass) console.log(`  ${c.classification.padEnd(13)} ${c.n}`);

  console.log(`markets: ${count(db, "SELECT COUNT(*) n FROM markets")} total, ` +
    `${count(db, "SELECT COUNT(*) n FROM markets WHERE resolved=1")} resolved`);

  const snaps = db
    .prepare("SELECT source, COUNT(*) n, MIN(snapshot_date) a, MAX(snapshot_date) b FROM leaderboard_snapshots GROUP BY source")
    .all() as { source: string; n: number; a: string; b: string }[];
  console.log(`leaderboard snapshots:${snaps.length === 0 ? " none" : ""}`);
  for (const s of snaps) console.log(`  ${s.source.padEnd(13)} ${s.n} rows, ${s.a} → ${s.b}`);

  console.log(`backtest runs: ${count(db, "SELECT COUNT(*) n FROM backtest_runs")}`);
}

if (isEntrypoint(import.meta.url)) main();
