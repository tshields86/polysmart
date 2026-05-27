import { getPositional, isEntrypoint } from "@/lib/cli";
import { getDb } from "@/lib/db/client";
import {
  selectWallet,
  selectWalletMarketResolutions,
  selectWalletTrades,
} from "@/lib/db/queries";
import {
  reconstructPositions,
  type MarketResolution,
  type PositionTrade,
} from "@/lib/backtest/positions";

/**
 * inspect:wallet — prints a debug summary for one wallet: stored classification,
 * reconstructed position stats, and recent trades.
 *
 *   npm run inspect:wallet -- 0xabc123...
 */

const HOUR = 3600;

function fmtTs(ts: number | null | undefined): string {
  return ts ? new Date(ts * 1000).toISOString().slice(0, 16).replace("T", " ") : "—";
}

function median(xs: number[]): number {
  if (xs.length === 0) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? (s[m - 1] + s[m]) / 2 : s[m];
}

function main(): void {
  const arg = getPositional();
  if (!arg) {
    console.error("usage: npm run inspect:wallet -- 0xWALLET");
    process.exit(1);
  }
  const wallet = arg.toLowerCase();
  const db = getDb();

  const row = selectWallet(db, wallet);
  if (!row) {
    console.error(`No wallet ${wallet} in the database. Run sync:leaderboard / sync:wallets first.`);
    process.exit(1);
  }

  const tradeRows = selectWalletTrades(db, wallet);
  const trades: PositionTrade[] = tradeRows.map((r) => ({
    conditionId: r.condition_id,
    asset: r.asset,
    side: r.side === "SELL" ? "SELL" : "BUY",
    size: r.size,
    usdcSize: r.usdc_size,
    price: r.price,
    timestamp: r.timestamp,
    outcomeIdx: r.outcome_idx,
  }));
  const resolutions = new Map<string, MarketResolution>();
  for (const m of selectWalletMarketResolutions(db, wallet)) {
    resolutions.set(m.condition_id, {
      resolved: m.resolved === 1,
      endDateTs: m.end_date_ts,
      resolvedOutcomeIdx: m.resolved_outcome_idx,
      resolvedOutcomePrice: m.resolved_outcome_price,
    });
  }

  const positions = reconstructPositions(trades, resolutions);
  const closed = positions.filter((p) => p.isClosed && p.durationSeconds != null && p.realizedPnlUsd != null);
  const byResolution = closed.filter((p) => p.closeReason === "resolution");
  const open = positions.filter((p) => !p.isClosed);
  const realized = closed.reduce((s, p) => s + (p.realizedPnlUsd ?? 0), 0);
  const wins = closed.filter((p) => (p.realizedPnlUsd ?? 0) > 0).length;
  const markets = new Set(trades.map((t) => t.conditionId)).size;
  const medHoldHours = closed.length > 0 ? median(closed.map((p) => p.durationSeconds!)) / HOUR : NaN;

  console.log(`\nWallet ${row.proxy_wallet}`);
  console.log(`  name: ${row.display_name ?? "—"}   pseudonym: ${row.pseudonym ?? "—"}`);
  console.log(`  classification: ${row.classification}${row.classification_reason ? ` — ${row.classification_reason}` : ""} (as of ${fmtTs(row.classified_at_ts)})`);
  console.log(`  first seen: ${fmtTs(row.first_seen_ts)}   last synced: ${fmtTs(row.last_synced_ts)}`);
  console.log(`  trades: ${trades.length} across ${markets} markets`);
  console.log(`  positions: ${closed.length} closed (${byResolution.length} by resolution), ${open.length} open`);
  if (closed.length > 0) {
    console.log(`  realized P&L: $${realized.toFixed(2)}   win rate: ${((wins / closed.length) * 100).toFixed(1)}%   median hold: ${medHoldHours.toFixed(1)}h`);
  }

  console.log("\n  recent trades:");
  const recent = [...tradeRows].sort((a, b) => b.timestamp - a.timestamp).slice(0, 10);
  for (const t of recent) {
    console.log(
      `    ${fmtTs(t.timestamp)}  ${t.side.padEnd(4)} ${t.size.toFixed(2).padStart(10)} @ ${t.price.toFixed(3)}  ${t.condition_id.slice(0, 12)}… (outcome ${t.outcome_idx ?? "?"})`,
    );
  }
  console.log("");
}

if (isEntrypoint(import.meta.url)) main();
