import { z } from "zod";
import { gammaFetcher, RateLimitedFetcher } from "@/lib/polymarket/fetcher";
import { gammaMarketSchema, type GammaMarket } from "@/lib/polymarket/types";

/**
 * Gamma API client — market and event metadata. One function per documented
 * endpoint. Throttled by the dedicated `gammaFetcher` (gotcha #8). Each
 * function takes an optional fetcher so tests can inject a fixture-backed one.
 */

const MAX_LIMIT = 500;

export interface MarketsFilter {
  active?: boolean;
  closed?: boolean;
  archived?: boolean;
  /** condition_ids — plural; the singular `condition_id` is silently ignored. */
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
    condition_ids: filter.conditionIds?.join(","),
    end_date_min: filter.endDateMin,
    end_date_max: filter.endDateMax,
    limit: filter.limit ?? MAX_LIMIT,
    offset: filter.offset ?? 0,
  };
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

/** Fetches markets by condition_id. Returns one entry per id that exists. */
export async function getMarketsByConditionIds(
  conditionIds: string[],
  fetcher: RateLimitedFetcher = gammaFetcher,
): Promise<GammaMarket[]> {
  if (conditionIds.length === 0) return [];
  return getMarkets({ conditionIds, limit: conditionIds.length }, fetcher);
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
