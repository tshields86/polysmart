# Polysmart

Read-only Polymarket smart-money tracker and walk-forward backtester. Tests the
hypothesis that copy-trading Polymarket's most consistently profitable wallets
beats holding USDC, after realistic lag and slippage.

**Phase 1 is local-only and analytical.** No trading, no order placement, no
private keys. See `TASK.md` for scope, `TECHNICAL_SPEC.md` for architecture, and
`CLAUDE.md` for conventions and gotchas.

**To actually run the pipeline end-to-end, see [`RUNBOOK.md`](RUNBOOK.md).**
**Phase 1 result and decision: [`RESULT.md`](RESULT.md).**

## Requirements

- Node.js 22+
- npm

## Setup

```bash
npm install
cp .env.example .env   # optional — defaults work out of the box
```

## Commands

```bash
npm run dev              # Next.js dev server at localhost:3000
npm run build            # production build
npm run typecheck        # tsc --noEmit
npm run lint             # next lint
npm run test             # vitest run

# Database (local SQLite at data/polysmart.db)
npm run db:migrate       # apply pending migrations
npm run db:reset         # drop and rebuild (dev only)

# Sync jobs (manual; same code path as future cron) — run in this order
npm run sync:leaderboard
npm run sync:wallets -- --limit 20   # omit --limit to sync ALL wallets (slow)
npm run sync:markets
npm run sync:trades                  # optional
npm run classify:all                 # after markets are synced

# Backfill historical leaderboards, then backtest
npm run backfill:leaderboard -- --from 2024-06-01 --to 2026-05-01
npm run backtest -- --from 2024-06-01 --to 2026-05-01 --lag 15 --size 1000
npm run backtest:sensitivity -- --from 2024-06-01 --to 2026-05-01

# Debug helpers
npm run inspect:wallet -- 0xabc123...
```

> Build status: the analytical pipeline (DB, API clients, sync jobs, classifier,
> historical backfill, walk-forward backtester, sensitivity sweep) is complete
> and runnable from the CLI — see [`RUNBOOK.md`](RUNBOOK.md). The Next.js
> dashboard is deferred (explicitly droppable; the CLI report is the deliverable).
