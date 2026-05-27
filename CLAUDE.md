# CLAUDE.md — Operating Manual

This file is read at the start of every Claude Code session. Keep it tight; long-form architecture belongs in `TECHNICAL_SPEC.md`.

## Project at a glance

Polysmart is a read-only Polymarket smart-money tracker and backtester. We hit Polymarket's public APIs, identify wallets on the profit leaderboard, filter out market-maker / arbitrage signatures, and replay their trades through a walk-forward backtest to test whether copy-trading produces excess returns.

**No private keys, no order placement, no trading code anywhere in this repo.** If a task seems to require either, stop and ask Travis before proceeding.

## Tech stack

- **Runtime:** Node.js 22+, TypeScript strict mode
- **Framework:** Next.js 15 (App Router, server components by default)
- **DB:** SQLite via `better-sqlite3` (synchronous; correct choice for this workload)
- **HTTP:** built-in `fetch`. No axios, no got, no node-fetch.
- **Validation:** `zod` for all external API responses
- **Charts:** `recharts` (Travis used it for Breezlist)
- **Scheduling:** Phase 1 is local-only — sync jobs run on demand from the CLI (or local OS cron). Vercel Cron is Phase 2; do not build `/api/cron/*` routes or `vercel.json` yet.
- **Testing:** `vitest`
- **No ORM in Phase 1.** Raw SQL with prepared statements. Add Drizzle only if schema churn becomes painful.

> **Deployment, in one line:** Phase 1 runs entirely on the local machine with a SQLite file — no Vercel, no hosted DB, no cron infrastructure. See TECHNICAL_SPEC.md §Deployment.

## Commands

```bash
npm run dev              # next dev
npm run build            # next build
npm run typecheck        # tsc --noEmit
npm run lint             # next lint
npm run test             # vitest run
npm run test:watch       # vitest

# DB
npm run db:migrate       # apply pending migrations
npm run db:reset         # drop and rebuild (dev only — confirms)

# Sync jobs (manual; same code path as cron)
npm run sync:leaderboard
npm run sync:wallets
npm run sync:markets
npm run sync:trades

# Backtest CLI
npm run backtest -- --from 2024-01-01 --to 2025-06-01 --lag 15 --size 1000
npm run backtest:sensitivity -- --from 2024-01-01 --to 2025-06-01   # sweeps the grid

# Debug helpers
npm run inspect:wallet -- 0xabc123...
npm run classify:all     # re-run filter on all wallets
```

## File layout

See `TECHNICAL_SPEC.md` §File Structure for the canonical layout. Quick reference:

- `app/` — Next.js pages and API routes
- `lib/polymarket/` — API client wrappers (gamma, data, shared fetcher)
- `lib/db/` — SQLite client, schema, migrations, named queries
- `lib/backtest/` — backtester engine, slippage models, classifier
- `lib/jobs/` — sync jobs (callable from cron and CLI)
- `scripts/` — one-off CLI tools
- `data/polysmart.db` — SQLite file (gitignored)
- `tests/fixtures/polymarket/` — recorded API responses for tests

## Conventions

### TypeScript

- Strict mode, no implicit any
- `import type` for type-only imports
- Use `unknown` over `any`; if you must use `any`, comment why
- Prefer named exports; default exports only for Next.js pages and route handlers
- Async functions return `Promise<T>`, not `Promise<T | Error>` — throw, don't return error unions

### SQL

- Raw SQL in `lib/db/sql/*.sql` files, loaded via `fs.readFileSync` at module top-level so the cost is paid once
- Prepared statements only — never string-interpolate user input
- All timestamps stored as Unix seconds (integer), matching Polymarket's API
- All USD amounts stored as `REAL` (float). We don't need penny-precision for analytics. If we ever do, migrate to integer cents.
- Migrations are numbered (`001_init.sql`, `002_add_x.sql`) and tracked in a `_migrations` table

### API client design

- One module per Polymarket API surface (`lib/polymarket/gamma.ts`, `lib/polymarket/data.ts`)
- Each function maps 1:1 to a documented endpoint
- All clients share a single rate-limited fetcher (`lib/polymarket/fetcher.ts`) — 25 req/s ceiling, exponential backoff on 429
- Responses validated with `zod` schemas before returning
- Pagination handled inside the client; callers get a complete array or an async iterator for very large pulls

### Naming

- Polymarket calls wallets `proxyWallet` (the on-chain Safe/Gnosis address). We use `proxy_wallet` in DB columns and `proxyWallet` in TS code to match upstream.
- The market identifier is `condition_id`, a 0x-prefixed 64-hex string. Canonical key.
- The outcome token is `asset`, a long decimal string ID (256-bit integer). **Always store as string**, never parse to `number`.

### Git

- Commit frequently — one concept per commit, as soon as a coherent unit of work is done.
- Do **not** add the Claude Code signature or `Co-Authored-By: Claude` trailer to commit messages.

## Gotchas — read these before you debug

1. **Asset IDs are 256-bit integers.** Store and compare as strings. `Number(asset)` silently loses precision. `BigInt(asset)` works if you need math.

2. **Timestamps are Unix *seconds*, not ms.** Multiply by 1000 for `new Date()`. Polymarket's docs are inconsistent about this; trust the data.

3. **The Data API's `/trades` endpoint has paired `filterType` + `filterAmount`.** They must be provided together or omitted together. Sending one without the other returns 400.

4. **Pagination is offset/limit, not cursor.** Max limit per call is 500. The fetcher respects this.

5. **Markets get archived.** A `condition_id` that worked last week may 404 on Gamma. Cache market metadata locally and never re-fetch resolved markets.

6. **Negative-risk markets exist.** Some events have multiple markets sharing a "complete universe" relationship and support one-way conversion (No tokens → Yes tokens + USDC). Treat each `condition_id` independently in the backtest; do not net positions across an event.

7. **Profit on the leaderboard is realized + unrealized.** A wallet can rank #1 today and crash next week. The walk-forward design handles this — don't shortcut it by using today's leaderboard for historical evaluation.

8. **Rate limits.** Data API ~30 req/s; we cap at 25. Gamma ~60 req/min — much stricter; throttle separately if hitting it heavily.

9. **The community-maintained Data API docs are more complete than the official ones.** See "Resources" below.

10. **`/activity` caps offset at 3000** ("max historical activity offset of 3000 exceeded" → 400). You cannot reach deep history by offset alone. `iterateActivity` works around this with time-windowed pagination: it's newest-first (`sortBy=TIMESTAMP` is DESC) and `end` is an upper-bound timestamp filter, so it pages by offset within a window then advances `end` past the oldest item seen.

## Definition of "done" for any task

- `npm run typecheck` passes
- `npm run lint` passes
- New logic has tests where correctness matters (sync jobs, backtester math — yes; UI components — only if non-trivial)
- New schema changes have a numbered migration file
- README or TECHNICAL_SPEC updated if user-visible behavior changed
- No `TODO(polysmart):` left without a corresponding GitHub issue or note to Travis

## When to stop and ask

- The spec is ambiguous on a load-bearing detail (e.g., how to handle a corner case in the backtester)
- The task seems to require writing trading or signing code
- An API endpoint returns data shaped differently than the schema expects, and the difference looks meaningful
- Performance is suddenly bad (a query that should be milliseconds is taking seconds) — could indicate a schema or index issue we should fix together

Don't ask about: code style preferences (use this file), minor naming, file placement (use TECHNICAL_SPEC.md).

## Resources

- Polymarket official docs: https://docs.polymarket.com
- Community Data API docs (more complete): https://polymarket.notion.site/Polymarket-Data-API-Docs-15fd316c50d58062bf8ee1b4bcf3d461
- Bitquery GraphQL (fallback for historical fills if Data API is gappy): https://docs.bitquery.io/docs/examples/polymarket-api/
- `py-clob-client` GitHub (Python; reference only — we don't use it): https://github.com/Polymarket/py-clob-client

## Project values

- **Honesty over optimism in metrics.** If a backtest looks good, double-check the lag and slippage assumptions before celebrating.
- **Boring code over clever code.** This is a research tool, not a framework. Readability wins.
- **Small, surgical PRs.** One concept per commit. Easy to roll back.
