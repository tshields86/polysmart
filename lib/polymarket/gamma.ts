import { z } from "zod";
import { gammaFetcher, RateLimitedFetcher } from "@/lib/polymarket/fetcher";
import { gammaMarketSchema, type GammaMarket } from "@/lib/polymarket/types";

/**
 * Gamma API client — market and event metadata. One function per documented
 * endpoint. Throttled by the dedicated `gammaFetcher` (gotcha #8). Each
 * function takes an optional fetcher so tests can inject a fixture-backed one.
 */

const MAX_LIMIT = 500;
/** condition_ids are repeated params; keep batches well under any URL length limit. */
const CONDITION_ID_BATCH = 50;

export interface MarketsFilter {
  active?: boolean;
  closed?: boolean;
  archived?: boolean;
  /** condition_ids — plural, sent as repeated params. The singular form is ignored. */
  conditionIds?: string[];
  /** end_date_min / end_date_max, ISO 8601. */
  endDateMin?: string;
  endDateMax?: string;
  limit?: number;
  offset?: number;
}

function toQuery(filter: MarketsFilter) {
  return {
    active: filter.active,
    closed: filter.closed,
    archived: filter.archived,
    condition_ids: filter.conditionIds, // array → repeated params (see fetcher.buildUrl)
    end_date_min: filter.endDateMin,
    end_date_max: filter.endDateMax,
    limit: filter.limit ?? MAX_LIMIT,
    offset: filter.offset ?? 0,
  };
}

function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

/** One page of /markets. Use `iterateMarkets` to walk every page. */
export async function getMarkets(
  filter: MarketsFilter = {},
  fetcher: RateLimitedFetcher = gammaFetcher,
): Promise<GammaMarket[]> {
  const data = await fetcher.getJson("/markets", { query: toQuery(filter) });
  return z.array(gammaMarketSchema).parse(data);
}

/** Walks every page of /markets matching `filter` (offset/limit, max 500/page). */
export async function* iterateMarkets(
  filter: MarketsFilter = {},
  fetcher: RateLimitedFetcher = gammaFetcher,
): AsyncGenerator<GammaMarket> {
  const limit = filter.limit ?? MAX_LIMIT;
  let offset = filter.offset ?? 0;
  for (;;) {
    const page = await getMarkets({ ...filter, limit, offset }, fetcher);
    for (const market of page) yield market;
    if (page.length < limit) break;
    offset += limit;
  }
}

/**
 * Fetches markets by condition_id regardless of state. Gamma's default filter
 * returns only OPEN markets and `closed=true` returns only CLOSED ones, so we
 * make two passes per batch and merge — there is no single call that returns
 * both. Returns one entry per id that exists.
 *
 * TODO(polysmart): very old markets that are `archived=true` may still be
 * missed; add an archived pass if backfill turns up gaps. Note to Travis.
 */
export async function getMarketsByConditionIds(
  conditionIds: string[],
  fetcher: RateLimitedFetcher = gammaFetcher,
  opts: { onProgress?: (batchesDone: number, totalBatches: number, found: number) => void } = {},
): Promise<GammaMarket[]> {
  if (conditionIds.length === 0) return [];
  const byId = new Map<string, GammaMarket>();
  const batches = chunk(conditionIds, CONDITION_ID_BATCH);
  let done = 0;
  for (const batch of batches) {
    for (const closed of [undefined, true] as const) {
      const page = await getMarkets({ conditionIds: batch, closed, limit: batch.length }, fetcher);
      for (const market of page) byId.set(market.conditionId, market);
    }
    done += 1;
    opts.onProgress?.(done, batches.length, byId.size);
  }
  return [...byId.values()];
}

/** Single market by slug, or null if not found. */
export async function getMarketBySlug(
  slug: string,
  fetcher: RateLimitedFetcher = gammaFetcher,
): Promise<GammaMarket | null> {
  const data = await fetcher.getJson("/markets", { query: { slug } });
  const markets = z.array(gammaMarketSchema).parse(data);
  return markets[0] ?? null;
}
