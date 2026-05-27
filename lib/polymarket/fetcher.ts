import { config } from "@/lib/config";

/** Thrown when a request ultimately fails (non-retryable status or retries exhausted). */
export class FetcherError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "FetcherError";
  }
}

type FetchImpl = typeof fetch;
type SleepImpl = (ms: number) => Promise<void>;
const defaultSleep: SleepImpl = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export type QueryParams = Record<
  string,
  string | number | boolean | string[] | undefined | null
>;

/**
 * Spaces requests to at most `maxReqPerSec` by handing out monotonically
 * increasing time slots. Simple, deterministic, and good enough for a
 * single-process research tool.
 */
class RateLimiter {
  private readonly intervalMs: number;
  private nextSlot = 0;

  constructor(
    maxReqPerSec: number,
    private readonly sleep: SleepImpl,
  ) {
    this.intervalMs = 1000 / maxReqPerSec;
  }

  async acquire(): Promise<void> {
    const now = Date.now();
    const slot = Math.max(now, this.nextSlot);
    this.nextSlot = slot + this.intervalMs;
    const wait = slot - now;
    if (wait > 0) await this.sleep(wait);
  }
}

export interface RetryInfo {
  url: string;
  status?: number;
  attempt: number;
  delayMs: number;
}

export interface RateLimitedFetcherOptions {
  baseUrl: string;
  maxReqPerSec: number;
  maxRetries?: number;
  baseBackoffMs?: number;
  /** Injectable for tests. Defaults to the global fetch. */
  fetchImpl?: FetchImpl;
  /** Injectable for tests so backoff/limiter waits are instant. */
  sleepImpl?: SleepImpl;
  /** Called before each retry so callers can surface backoff visibility. */
  onRetry?: (info: RetryInfo) => void;
}

export interface GetJsonOptions {
  query?: QueryParams;
  signal?: AbortSignal;
  maxRetries?: number;
}

/**
 * A rate-limited JSON GET client for one API surface. Retries 429 and 5xx with
 * exponential backoff (honoring `Retry-After`), throws `FetcherError` on
 * non-retryable statuses or once retries are exhausted. Callers validate the
 * returned `unknown` with a zod schema.
 */
export class RateLimitedFetcher {
  private readonly baseUrl: string;
  private readonly limiter: RateLimiter;
  private readonly maxRetries: number;
  private readonly baseBackoffMs: number;
  private readonly fetchImpl: FetchImpl;
  private readonly sleep: SleepImpl;
  private readonly onRetry?: (info: RetryInfo) => void;

  constructor(opts: RateLimitedFetcherOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, "");
    this.maxRetries = opts.maxRetries ?? 6;
    this.baseBackoffMs = opts.baseBackoffMs ?? 500;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.sleep = opts.sleepImpl ?? defaultSleep;
    this.onRetry = opts.onRetry;
    this.limiter = new RateLimiter(opts.maxReqPerSec, this.sleep);
  }

  async getJson(path: string, options: GetJsonOptions = {}): Promise<unknown> {
    const url = this.buildUrl(path, options.query);
    const maxRetries = options.maxRetries ?? this.maxRetries;

    let attempt = 0;
    for (;;) {
      await this.limiter.acquire();

      let res: Response;
      try {
        res = await this.fetchImpl(url, { signal: options.signal });
      } catch (err) {
        // Network error (DNS, reset, timeout) — retry like a 5xx.
        if (attempt < maxRetries) {
          const delayMs = this.backoffMs(attempt);
          this.onRetry?.({ url, attempt: attempt + 1, delayMs });
          await this.sleep(delayMs);
          attempt += 1;
          continue;
        }
        const cause = (err as Error).cause;
        throw new FetcherError(
          `GET ${url} failed (network, after ${maxRetries} retries): ${(err as Error).message}${cause ? ` — ${String(cause)}` : ""}`,
        );
      }

      if (res.ok) return res.json();

      const retryable = res.status === 429 || res.status >= 500;
      if (retryable && attempt < maxRetries) {
        const delayMs = this.parseRetryAfter(res.headers.get("retry-after")) ?? this.backoffMs(attempt);
        this.onRetry?.({ url, status: res.status, attempt: attempt + 1, delayMs });
        await this.sleep(delayMs);
        attempt += 1;
        continue;
      }

      throw new FetcherError(`GET ${url} failed: ${res.status} ${res.statusText}`, res.status);
    }
  }

  private buildUrl(path: string, query?: QueryParams): string {
    const url = new URL(this.baseUrl + (path.startsWith("/") ? path : `/${path}`));
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (value === undefined || value === null) continue;
        if (Array.isArray(value)) {
          // Repeated params, e.g. ?condition_ids=a&condition_ids=b — Gamma
          // ignores comma-joined lists, so each value gets its own pair.
          for (const v of value) url.searchParams.append(key, String(v));
        } else {
          url.searchParams.set(key, String(value));
        }
      }
    }
    return url.toString();
  }

  private backoffMs(attempt: number): number {
    const exponential = this.baseBackoffMs * 2 ** attempt;
    const jitter = Math.random() * this.baseBackoffMs;
    return exponential + jitter;
  }

  private parseRetryAfter(header: string | null): number | undefined {
    if (!header) return undefined;
    const seconds = Number(header);
    return Number.isFinite(seconds) ? seconds * 1000 : undefined;
  }
}

function logRetry(api: string): (info: RetryInfo) => void {
  return ({ status, attempt, delayMs, url }) =>
    console.warn(
      `[${api}] retry ${attempt} in ${Math.round(delayMs)}ms ` +
        `(${status ? `HTTP ${status}` : "network"}): ${url}`,
    );
}

/** Shared Data API fetcher — ~30 req/s ceiling, we cap at 25 (config). */
export const dataFetcher = new RateLimitedFetcher({
  baseUrl: config.polymarket.dataBaseUrl,
  maxReqPerSec: config.polymarket.maxReqPerSec,
  onRetry: logRetry("data"),
});

/** Gamma is much stricter (~60 req/min); throttle it separately (gotcha #8). */
export const gammaFetcher = new RateLimitedFetcher({
  baseUrl: config.polymarket.gammaBaseUrl,
  maxReqPerSec: 1,
  onRetry: logRetry("gamma"),
});
