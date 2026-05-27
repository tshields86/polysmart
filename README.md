# Polysmart

Read-only Polymarket smart-money tracker and walk-forward backtester. Tests the
hypothesis that copy-trading Polymarket's most consistently profitable wallets
beats holding USDC, after realistic lag and slippage.

**Phase 1 is local-only and analytical.** No trading, no order placement, no
private keys. See `TASK.md` for scope, `TECHNICAL_SPEC.md` for architecture, and
`CLAUDE.md` for conventions and gotchas.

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

# Sync jobs (manual; same code path as future cron)
npm run sync:leaderboard
npm run sync:wallets
npm run sync:markets
npm run sync:trades

# Backtest
npm run backtest -- --from 2024-01-01 --to 2025-06-01 --lag 15 --size 1000
npm run backtest:sensitivity -- --from 2024-01-01 --to 2025-06-01

# Debug helpers
npm run inspect:wallet -- 0xabc123...
npm run classify:all
```

> Build status: **Step 1 (scaffold)** complete — compiles and lints; no behavior
> yet. Subsequent steps (DB layer, API clients, sync jobs, classifier,
> backtester, dashboard) land in order per the build plan.
