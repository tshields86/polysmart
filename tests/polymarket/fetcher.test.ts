import { describe, it, expect, vi } from "vitest";
import { RateLimitedFetcher, FetcherError } from "@/lib/polymarket/fetcher";

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
    ...init,
  });
}

/** Builds a fetcher with instant sleeps and a mock fetch. */
function makeFetcher(fetchImpl: typeof fetch, opts?: { maxRetries?: number; baseBackoffMs?: number }) {
  const sleep = vi.fn(() => Promise.resolve());
  const fetcher = new RateLimitedFetcher({
    baseUrl: "https://example.test",
    maxReqPerSec: Infinity, // disable limiter spacing so `sleep` reflects backoff only
    maxRetries: opts?.maxRetries ?? 3,
    baseBackoffMs: opts?.baseBackoffMs ?? 10,
    fetchImpl,
    sleepImpl: sleep,
  });
  return { fetcher, sleep };
}

describe("RateLimitedFetcher", () => {
  it("returns parsed JSON on success", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse([{ ok: true }]));
    const { fetcher } = makeFetcher(fetchImpl as unknown as typeof fetch);

    const data = await fetcher.getJson("/x");
    expect(data).toEqual([{ ok: true }]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("builds URLs with query params, skipping undefined/null", async () => {
    let capturedUrl = "";
    const fetchImpl = vi.fn(async (url: string) => {
      capturedUrl = url;
      return jsonResponse([]);
    });
    const { fetcher } = makeFetcher(fetchImpl as unknown as typeof fetch);

    await fetcher.getJson("/markets", {
      query: { limit: 500, closed: true, slug: undefined, x: null },
    });

    const url = new URL(capturedUrl);
    expect(url.pathname).toBe("/markets");
    expect(url.searchParams.get("limit")).toBe("500");
    expect(url.searchParams.get("closed")).toBe("true");
    expect(url.searchParams.has("slug")).toBe(false);
    expect(url.searchParams.has("x")).toBe(false);
  });

  it("emits array query values as repeated params", async () => {
    let capturedUrl = "";
    const fetchImpl = vi.fn(async (url: string) => {
      capturedUrl = url;
      return jsonResponse([]);
    });
    const { fetcher } = makeFetcher(fetchImpl as unknown as typeof fetch);

    await fetcher.getJson("/markets", { query: { condition_ids: ["0xaaa", "0xbbb"] } });

    const url = new URL(capturedUrl);
    expect(url.searchParams.getAll("condition_ids")).toEqual(["0xaaa", "0xbbb"]);
  });

  it("retries on 429 then succeeds", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(new Response("", { status: 429 }))
      .mockResolvedValueOnce(jsonResponse([{ recovered: true }]));
    const { fetcher, sleep } = makeFetcher(fetchImpl as unknown as typeof fetch);

    const data = await fetcher.getJson("/x");
    expect(data).toEqual([{ recovered: true }]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1); // one backoff between attempts
  });

  it("honors Retry-After (seconds) for the backoff delay", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(new Response("", { status: 429, headers: { "retry-after": "2" } }))
      .mockResolvedValueOnce(jsonResponse([]));
    const { fetcher, sleep } = makeFetcher(fetchImpl as unknown as typeof fetch);

    await fetcher.getJson("/x");
    expect(sleep).toHaveBeenLastCalledWith(2000);
  });

  it("retries on 5xx then throws FetcherError once retries are exhausted", async () => {
    const fetchImpl = vi.fn(async () => new Response("", { status: 503 }));
    const { fetcher, sleep } = makeFetcher(fetchImpl as unknown as typeof fetch, { maxRetries: 2 });

    await expect(fetcher.getJson("/x")).rejects.toBeInstanceOf(FetcherError);
    // initial attempt + 2 retries = 3 calls; 2 backoff sleeps
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it("does not retry non-retryable statuses (404)", async () => {
    const fetchImpl = vi.fn(async () => new Response("", { status: 404, statusText: "Not Found" }));
    const { fetcher } = makeFetcher(fetchImpl as unknown as typeof fetch);

    await expect(fetcher.getJson("/missing")).rejects.toMatchObject({ status: 404 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
