import type Database from "better-sqlite3";
import { isEntrypoint } from "@/lib/cli";
import { getDb } from "@/lib/db/client";
import {
  selectConditionIdsNeedingSync,
  upsertMarket,
  type MarketRow,
} from "@/lib/db/queries";
import { gammaFetcher, RateLimitedFetcher } from "@/lib/polymarket/fetcher";
import { getMarketsByConditionIds } from "@/lib/polymarket/gamma";
import type { GammaMarket } from "@/lib/polymarket/types";

/**
 * sync:markets — fetches and caches metadata for every market referenced by a
 * trade that we don't yet have (or that is unresolved and stale). Derives
 * resolution from `outcomePrices`. Resolved markets are never re-fetched.
 */

const DAY_SECONDS = 24 * 60 * 60;
const RESOLVED_PRICE_THRESHOLD = 0.99; // a winning outcome settles at ~1.0

function isoToUnixSeconds(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const ms = new Date(iso).getTime();
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

/**
 * Maps a Gamma market to our row, deriving resolution. A market is `resolved`
 * only when it is closed AND one outcome priced ~1.0 (a definitive winner);
 * closed-but-ambiguous (e.g. voided) markets stay unresolved.
 */
export function mapGammaMarket(market: GammaMarket, syncedTs: number): MarketRow {
  const outcomes = market.outcomes ?? [];
  const tokenIds = market.clobTokenIds ?? [];
  const prices = (market.outcomePrices ?? []).map(Number);
  const closed = market.closed ? 1 : 0;

  let resolved = 0;
  let resolvedIdx: number | null = null;
  let resolvedPrice: number | null = null;
  if (closed === 1 && prices.length > 0 && prices.every(Number.isFinite)) {
    const max = Math.max(...prices);
    if (max >= RESOLVED_PRICE_THRESHOLD) {
      resolved = 1;
      resolvedIdx = prices.indexOf(max);
      resolvedPrice = max;
    }
  }

  const outcomeTokens = outcomes.map((outcome, i) => ({
    asset: tokenIds[i] ?? null,
    outcome,
  }));

  return {
    condition_id: market.conditionId,
    slug: market.slug ?? null,
    question: market.question ?? null,
    event_slug: market.events?.[0]?.slug ?? null,
    end_date_ts: isoToUnixSeconds(market.endDate ?? market.endDateIso),
    closed,
    resolved,
    resolved_outcome_idx: resolvedIdx,
    resolved_outcome_price: resolvedPrice,
    outcome_tokens_json: JSON.stringify(outcomeTokens),
    last_synced_ts: syncedTs,
  };
}

export interface SyncMarketsOptions {
  db?: Database.Database;
  fetcher?: RateLimitedFetcher;
  /** Override "now" (Unix seconds) for deterministic tests. */
  now?: number;
}

export interface SyncMarketsSummary {
  requested: number;
  upserted: number;
}

export async function syncMarkets(opts: SyncMarketsOptions = {}): Promise<SyncMarketsSummary> {
  const db = opts.db ?? getDb();
  const fetcher = opts.fetcher ?? gammaFetcher;
  const now = opts.now ?? Math.floor(Date.now() / 1000);

  const ids = selectConditionIdsNeedingSync(db, now - DAY_SECONDS);
  if (ids.length === 0) {
    console.log("sync:markets — no markets need fetching");
    return { requested: 0, upserted: 0 };
  }

  console.log(`sync:markets — fetching ${ids.length} market(s) from Gamma (~1 req/s)…`);
  const markets = await getMarketsByConditionIds(ids, fetcher, {
    onProgress: (done, total, found) =>
      console.log(`  [${done}/${total} batches] ${found} markets fetched`),
  });
  db.transaction(() => {
    for (const market of markets) upsertMarket(db, mapGammaMarket(market, now));
  })();

  const missing = ids.length - markets.length;
  if (missing > 0) {
    console.log(`sync:markets: ${missing} condition_id(s) returned nothing (archived/404?)`);
  }
  return { requested: ids.length, upserted: markets.length };
}

if (isEntrypoint(import.meta.url)) {
  syncMarkets()
    .then((s) => console.log(`Done: upserted ${s.upserted}/${s.requested} markets`))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
