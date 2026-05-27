# Technical Specification

## Overview

Polysmart is a Next.js + SQLite application that:

1. Periodically syncs the Polymarket leaderboard and the trade history of watched wallets
2. Filters out market-maker / arbitrageur signatures
3. Runs a walk-forward backtest that simulates copy-trading the survivors
4. Surfaces results in a small server-rendered dashboard

All data sources are public, unauthenticated REST APIs. No private keys, no signing, no trading code.

## System architecture

```
                       ┌──────────────────────────────┐
                       │  Polymarket Public APIs      │
                       │  ├─ Gamma  (markets/events)  │
                       │  └─ Data   (leaderboard,     │
                       │             trades, activity,│
                       │             positions)       │
                       └────────────┬─────────────────┘
                                    │ rate-limited fetcher (25 req/s)
                                    │
                       ┌────────────▼──────────────┐
                       │  Sync jobs (cron + CLI)   │
                       │  - leaderboard daily      │
                       │  - wallet activity hourly │
                       │  - market metadata daily  │
                       │  - resolved markets daily │
                       └────────────┬──────────────┘
                                    │
                       ┌────────────▼──────────────┐
                       │  SQLite (data/polysmart.db)│
                       │  see Data Model           │
                       └────────────┬──────────────┘
                                    │
                  ┌─────────────────┼─────────────────┐
                  │                 │                 │
        ┌─────────▼────────┐ ┌──────▼──────┐ ┌────────▼────────┐
        │ Backtester       │ │ Next.js UI  │ │ CLI scripts     │
        │ (walk-forward)   │ │ dashboard   │ │ ad-hoc analysis │
        └──────────────────┘ └─────────────┘ └─────────────────┘
```

## Data sources

### Gamma API — `https://gamma-api.polymarket.com`

Market and event metadata. No auth, ~60 req/min — *throttle separately* from Data API.

Endpoints used:

- `GET /markets` — paginated list. Filter by `active`, `closed`, `archived`, `end_date_min/max`
- `GET /markets/{slug}` — single market by slug
- `GET /events` — paginated event list

Key fields per market: `conditionId`, `slug`, `question`, `eventSlug`, `endDate`, `closed`, `resolvedBy`, `outcomes` (array of token IDs and labels), `outcomePrices` (final resolution prices, available after resolution).

### Data API — `https://data-api.polymarket.com`

The workhorse. No auth, ~30 req/s. We cap at 25 req/s.

Endpoints used:

- `GET /leaderboard?window={1d|7d|30d|all}&sortBy={profit|volume}&limit=N` — top wallets
- `GET /activity?user={proxyWallet}&start={ts}&end={ts}&type=TRADE&sortBy=TIMESTAMP` — per-wallet trade history, offset/limit paginated
- `GET /trades?filterType=CASH&filterAmount={usd}&start={ts}&end={ts}` — trades over a USD threshold across all wallets. Used for "biggest trade today" sanity views
- `GET /positions?user={proxyWallet}` — current open positions per wallet
- `GET /value?user={proxyWallet}` — total position value for wallet sizing context

Trade-bearing responses include: `proxyWallet`, `timestamp` (Unix seconds), `conditionId`, `asset`, `side` (BUY/SELL), `size` (token count), `usdcSize` (cash size in USDC), `price`, `transactionHash`, plus convenience market metadata.

### What we explicitly don't use (Phase 1)

- CLOB API — only needed for live order book and trading
- WebSocket subscriptions — REST polling is sufficient at our cadence
- Bridge API — irrelevant outside deposits/withdrawals
- `/prices-history` endpoint — we derive fill prices from observed trades instead (more honest about achievable fills)

## Data model

SQLite. All tables use the default rowid unless a natural PK exists. Indexes called out where they're load-bearing for the backtester.

### `wallets`

| column | type | notes |
|---|---|---|
| proxy_wallet | TEXT PRIMARY KEY | 0x-prefixed lowercase |
| pseudonym | TEXT | from activity records |
| display_name | TEXT | self-set name if present |
| first_seen_ts | INTEGER | earliest known trade ts |
| last_synced_ts | INTEGER | last trade ts pulled |
| classification | TEXT | smart_money / market_maker / arbitrageur / excluded / unknown |
| classification_reason | TEXT | which rule flagged it |
| classified_at_ts | INTEGER | when we last ran the classifier |

### `leaderboard_snapshots`

Captures the leaderboard daily so walk-forward evaluation can ask "who was on top as of date T?"

| column | type | notes |
|---|---|---|
| snapshot_date | TEXT | YYYY-MM-DD UTC |
| window | TEXT | 1d / 7d / 30d / all |
| sort_by | TEXT | profit / volume |
| rank | INTEGER | 1-based |
| proxy_wallet | TEXT | |
| profit_usd | REAL | |
| volume_usd | REAL | |

PRIMARY KEY (snapshot_date, window, sort_by, rank)

### `markets`

| column | type | notes |
|---|---|---|
| condition_id | TEXT PRIMARY KEY | |
| slug | TEXT | |
| question | TEXT | |
| event_slug | TEXT | |
| end_date_ts | INTEGER | |
| closed | INTEGER | 0/1 |
| resolved | INTEGER | 0/1 |
| resolved_outcome_idx | INTEGER | null if unresolved |
| resolved_outcome_price | REAL | typically 0.0 or 1.0 |
| outcome_tokens_json | TEXT | JSON array of `{asset, outcome}` |
| last_synced_ts | INTEGER | |

INDEX (closed, resolved)

### `trades`

The atomic unit. One row per on-chain trade by a tracked wallet.

| column | type | notes |
|---|---|---|
| transaction_hash | TEXT | |
| proxy_wallet | TEXT | |
| timestamp | INTEGER | Unix seconds |
| condition_id | TEXT | |
| asset | TEXT | outcome token id, string |
| outcome_idx | INTEGER | |
| side | TEXT | BUY / SELL |
| size | REAL | token count |
| usdc_size | REAL | cash size |
| price | REAL | |

PRIMARY KEY (transaction_hash, asset)
INDEX (proxy_wallet, timestamp)
INDEX (condition_id, timestamp)

### `simulated_trades`

Output of the backtester. One row per copied trade.

| column | type | notes |
|---|---|---|
| backtest_run_id | INTEGER | FK → backtest_runs |
| source_tx_hash | TEXT | the trade we copied |
| source_wallet | TEXT | |
| condition_id | TEXT | |
| asset | TEXT | |
| side | TEXT | |
| signal_ts | INTEGER | original trade ts |
| fill_ts | INTEGER | signal_ts + lag |
| signal_price | REAL | price on the original trade |
| fill_price | REAL | price after lag + slippage |
| size_usd | REAL | our position size (from config) |
| size_shares | REAL | size_usd / fill_price |
| exit_price | REAL | resolution price, or last mid if unresolved at eval end |
| pnl_usd | REAL | |
| resolved | INTEGER | 0/1 |

INDEX (backtest_run_id, fill_ts)

### `backtest_runs`

| column | type | notes |
|---|---|---|
| id | INTEGER PRIMARY KEY | |
| created_at_ts | INTEGER | |
| params_json | TEXT | full config snapshot |
| eval_start_ts | INTEGER | |
| eval_end_ts | INTEGER | |
| n_signals | INTEGER | |
| n_resolved | INTEGER | |
| total_pnl_usd | REAL | |
| total_capital_deployed_usd | REAL | |
| roi_pct | REAL | total_pnl / total_capital |
| sharpe | REAL | |
| max_dd_pct | REAL | |
| win_rate | REAL | resolved-only |

## Sync jobs

All sync jobs are idempotent — re-running pulls only new data.

### `sync:leaderboard` (daily, 00:30 UTC)

For each `(window, sort_by)` in `[(30d, profit), (7d, profit), (all, profit)]`:

1. Fetch top 500 from Data API `/leaderboard`
2. Upsert into `leaderboard_snapshots` with today's date
3. Upsert any new wallets into `wallets` with `classification = 'unknown'`

### `sync:wallets` (hourly during dev, daily in prod)

For each wallet in `wallets` not classified as `excluded`:

1. Fetch `/activity` since `last_synced_ts` (or beginning of time on first sync, paginated)
2. Upsert trade rows
3. Update `last_synced_ts` to the most recent trade timestamp pulled
4. If trade count > THRESHOLD or new `condition_id`s encountered, re-run classifier

First sync for a wallet may pull thousands of trades. Use the async iterator from the fetcher and commit in batches of 500.

### `sync:markets` (daily)

1. Find distinct `condition_id`s referenced in `trades` where the market row is missing, or `last_synced_ts > 24h ago` and `resolved = 0`
2. Fetch each from Gamma
3. Upsert. If `closed && resolvedOutcome != null`, mark resolved and store the price

### `sync:trades` (optional)

Hits `/trades` with a USD threshold to capture context trades that may not belong to tracked wallets. Not required for the core backtest; useful for "biggest trade of the day" sanity views.

## MM / arbitrageur filter

Run after every wallet sync. Wallet is classified `market_maker` if any apply:

- More than **200 trades per active day on average** over the last 30 active days
- **Median position duration < 30 minutes**
- More than **30% of trades hit both outcomes** (`outcome_idx = 0` and `outcome_idx = 1`) of the same `condition_id` within 1 hour

Wallet is classified `arbitrageur` if:

- More than **60% of trades close within 5 minutes** of opening
- **Median per-trade realized P&L below $5** (low-margin scalping)

Wallet is classified `smart_money` if:

- Has at least **10 resolved positions**
- **Realized win rate > 55%** on positions held > 4 hours
- **Median position duration between 1 hour and 14 days**
- Did not trigger any MM/arb rule

`unknown` otherwise. **Only `smart_money` wallets enter the backtest.**

All thresholds live in `lib/backtest/filters.ts` as exported constants — easy to tune from one place.

## Backtest engine

### Walk-forward design

Given evaluation window `[T_start, T_end]` and rebalance period `P` (default 7 days):

```
for T in [T_start, T_start + P, T_start + 2P, ..., T_end]:
    # Watchlist as of T — uses only data available before T
    watchlist = top_N_smart_money_wallets(as_of=T, window=30d, n=100)

    # Simulate copy-trading the watchlist's NEW positions during [T, T+P]
    for trade in trades_by(watchlist) within [T, T+P]:
        if trade.condition_id in current_simulated_positions:
            continue  # no pyramiding in Phase 1
        fill_ts = trade.timestamp + LAG_SECONDS
        fill_price = price_at(trade.condition_id, trade.asset, fill_ts)
                   + slippage(trade.side, size_usd)
        if fill_price is null: continue  # market too illiquid
        record simulated_trade(...)

    # Exits computed at end of run from resolution data
```

The crucial property: at evaluation step T, the classifier and the leaderboard ranking use **only** data with timestamp `< T`. Anything else leaks future information.

Implement this by:
- Computing `leaderboard_snapshots` for every day in the eval window during a one-time backfill (or relying on daily snapshots if you have enough history collected live)
- Running the classifier on a snapshot of `trades` filtered to `timestamp < T`

### Price-at-time lookup

For any `(condition_id, asset, ts)`, the simulated fill price comes from observed trades on that asset:

1. Find the **nearest trade after `ts`** for that asset, within 60 minutes
2. If none, use the **nearest before-and-after pair** and linearly interpolate
3. If neither, drop the signal (market too illiquid)

We don't call `/prices-history` because trade-derived prices are more honest about achievable fills.

### Slippage model

Linear bucketed in Phase 1:

| Position size | Slippage |
|---|---|
| $0 – $1k | +0.5¢ |
| $1k – $10k | +1.0¢ |
| $10k – $50k | +2.0¢ |
| $50k+ | +5.0¢ |

Applied in the direction that hurts us: **added to BUY fills, subtracted from SELL fills**. Tunable via config.

### Exit logic

Phase 1 default: **hold every position until market resolution.**

```
pnl_usd = (resolved_outcome_price - fill_price) * size_shares     for BUY
pnl_usd = (fill_price - resolved_outcome_price) * size_shares     for SELL
```

Unresolved positions at end-of-eval-window are marked-to-market at last observed price and flagged separately in the metrics so the reader knows what portion of P&L is settled vs paper.

Optional config flag: **exit when the source wallet exits the same position.** Useful sensitivity check.

### Metrics

Per backtest run, compute and store:

- **ROI %** — total P&L ÷ total capital deployed
- **Sharpe** — daily returns mean ÷ std × √365, on the daily equity curve
- **Max drawdown %** — peak-to-trough on the equity curve
- **Win rate** — fraction of resolved signals with positive P&L
- **By-wallet breakdown** — which wallets contributed the alpha (concentration risk check)
- **By-event-category breakdown** — politics / sports / crypto / other

Show distributions, not just means. A profitable strategy with one huge outlier is suspect.

### Sensitivity sweep

`npm run backtest:sensitivity` runs the engine across a grid:

- Lag: 5, 15, 30, 60 minutes
- Position size: $250, $1k, $5k
- Watchlist size: 20, 100, 500
- MM filter strictness: strict / loose / off

= 4 × 3 × 3 × 3 = 108 runs. Each ~10 seconds against cached data. Results stored as separate `backtest_runs` rows tagged with a sweep id.

The decision criterion in TASK.md ("holding across at least 3 of 4 sensitivity buckets") is measured against this output.

## Dashboard (Next.js)

Minimal routes:

- `/` — overview. Latest backtest summary card, top 10 watchlist wallets, recent signals from the last 24h
- `/wallets` — full watchlist table. Sort by realized P&L, win rate, position count, classification
- `/wallets/[address]` — single wallet detail. Recent trades, classification reasoning, mini equity curve
- `/backtests` — list of runs with summary stats and a small sparkline per run
- `/backtests/[id]` — single run detail. Equity curve, signal-by-signal table, by-wallet contribution breakdown
- `/markets/[slug]` — single market. All tracked-wallet trades on it, in time order

Server-rendered with a few client components for charts (Recharts). No client-side data fetching in Phase 1 — every page is a fresh server render against SQLite. Data is small enough that this is fine and dramatically simpler than client-side state management.

## File structure

```
polysmart/
├── app/
│   ├── (dashboard)/
│   │   ├── page.tsx                  # /
│   │   ├── wallets/
│   │   │   ├── page.tsx              # /wallets
│   │   │   └── [address]/page.tsx
│   │   ├── backtests/
│   │   │   ├── page.tsx
│   │   │   └── [id]/page.tsx
│   │   └── markets/
│   │       └── [slug]/page.tsx
│   ├── api/                          # Phase 2 only — not built in Phase 1
│   │   └── cron/
│   │       ├── leaderboard/route.ts  # POST → sync:leaderboard
│   │       ├── wallets/route.ts
│   │       └── markets/route.ts
│   └── layout.tsx
├── lib/
│   ├── config.ts                     # typed env-driven config
│   ├── polymarket/
│   │   ├── fetcher.ts                # rate-limited fetch + retries
│   │   ├── gamma.ts
│   │   ├── data.ts
│   │   └── types.ts                  # zod schemas + inferred types
│   ├── db/
│   │   ├── client.ts                 # singleton better-sqlite3
│   │   ├── schema.sql                # full DDL
│   │   ├── migrations/               # numbered migrations
│   │   └── queries/                  # named prepared statements
│   ├── backtest/
│   │   ├── engine.ts                 # walk-forward loop
│   │   ├── filters.ts                # MM/arb classifier
│   │   ├── slippage.ts
│   │   ├── pricing.ts                # price-at-time
│   │   ├── metrics.ts                # sharpe, dd, win rate
│   │   └── types.ts
│   └── jobs/
│       ├── sync-leaderboard.ts
│       ├── sync-wallets.ts
│       ├── sync-markets.ts
│       └── sync-trades.ts
├── scripts/
│   ├── run-backtest.ts               # CLI entry
│   ├── run-sensitivity.ts            # CLI entry for sweep
│   ├── classify-all.ts
│   └── inspect-wallet.ts             # debug helper
├── data/
│   └── polysmart.db                  # gitignored
├── tests/
│   ├── backtest/
│   │   ├── engine.test.ts
│   │   ├── filters.test.ts
│   │   ├── slippage.test.ts
│   │   └── metrics.test.ts
│   ├── polymarket/
│   │   └── fetcher.test.ts
│   └── fixtures/
│       └── polymarket/               # recorded responses
├── CLAUDE.md
├── TASK.md
├── TECHNICAL_SPEC.md
├── README.md
├── package.json
├── tsconfig.json
├── next.config.ts
├── vercel.json                       # Phase 2 only — cron config
└── .env.example
```

## Configuration

Single `lib/config.ts` exports a typed config object read from env, with sensible defaults:

```ts
export const config = {
  db: {
    path: process.env.DB_PATH ?? "data/polysmart.db",
  },
  polymarket: {
    gammaBaseUrl: "https://gamma-api.polymarket.com",
    dataBaseUrl:  "https://data-api.polymarket.com",
    maxReqPerSec: 25,
  },
  watchlist: {
    leaderboardWindow: "30d" as const,
    sortBy: "profit" as const,
    size: 100,
  },
  backtest: {
    lagSeconds: 15 * 60,
    positionSizeUsd: 1000,
    rebalanceDays: 7,
    minResolvedPositions: 10,
    allowSourceExit: false,
  },
  filters: {
    mmTradesPerDay: 200,
    mmMedianHoldMinutes: 30,
    mmBothSidesFraction: 0.30,
    arbCloseMinutes: 5,
    arbCloseFraction: 0.60,
    arbMedianPnlUsd: 5,
    smartMoneyMinWinRate: 0.55,
    smartMoneyMinHoldHours: 4,
    smartMoneyMaxHoldDays: 14,
  },
  cron: {
    secret: process.env.CRON_SECRET,
  },
} as const;
```

## Testing strategy

- **Pure functions:** unit-test thoroughly — slippage, metrics, classifier rules, walk-forward iterator. These are the correctness load-bearers.
- **API clients:** test against recorded fixtures in `tests/fixtures/polymarket/*.json`. Don't hit the live API in tests.
- **Backtest engine:** integration test against a small synthetic dataset (3 wallets, 5 markets, 30 trades, hand-computable P&L). Verify metrics by hand the first time.
- **Sync jobs:** smoke test that runs each end-to-end against fixtures.
- **UI:** no tests in Phase 1.

## Deployment

Deployment is split cleanly by phase. **Phase 1 is local-first; Phase 2 is Vercel.** Do not build Phase 2 infrastructure during Phase 1 — no `vercel.json`, no `/api/cron/*` routes, no hosted-DB client.

### Phase 1 — local-first (this project)

Phase 1 runs entirely on the developer's machine. No cloud, no hosting, no bill.

- **App:** `next dev` (or `next start`) serving the dashboard at `localhost:3000`
- **Database:** SQLite file at `data/polysmart.db` on local disk — see §Phase 1 database below
- **Sync jobs:** the sync logic lives in `lib/jobs/` and is invoked on demand via the CLI scripts (`npm run sync:*`). Optionally wire them to local OS `cron` if you want them automatic. There are no HTTP cron routes in Phase 1.
- **Backtests:** run from the CLI (`npm run backtest`, `npm run backtest:sensitivity`)

This is sufficient — not a shortcut — because a backtest runs against a **frozen historical dataset**. You do one historical pull, then run backtests against that snapshot as many times as you like. Continuous syncing only becomes necessary in Phase 2 (live alerts).

### Phase 1 database

**SQLite via `better-sqlite3`.** The entire database is one file (`data/polysmart.db`) read and written in-process. There is no database server, no connection string, no hosting. For a single-user, read-heavy analytical tool this is the correct choice, not a compromise: even tracking 500 wallets with deep history the file is tens to low-hundreds of MB — small enough to sit in RAM.

### Phase 2 — Vercel (future, conditional on Phase 1 result)

Phase 2 (live alerts) needs hands-off scheduled syncing and remote dashboard access, so it deploys:

- **App + cron:** Next.js on Vercel; scheduled syncs via Vercel Cron. This is where the `/api/cron/*` route handlers and `vercel.json` get built — thin HTTP wrappers around the same `lib/jobs/` sync logic written in Phase 1.
- **Database:** must move off local SQLite. Vercel is serverless — a function has an ephemeral filesystem and no persistent disk, so a file-based DB cannot survive there.
- **Cron `vercel.json`:**
  ```json
  {
    "crons": [
      { "path": "/api/cron/leaderboard", "schedule": "30 0 * * *" },
      { "path": "/api/cron/wallets",     "schedule": "0 */1 * * *" },
      { "path": "/api/cron/markets",     "schedule": "0 1 * * *" }
    ]
  }
  ```
- **Cron routes** guarded by a `CRON_SECRET` header check.

### Phase 2 database choice

The data model is **relational** (`trades` join `markets` join `wallets`) and the backtester workload is **analytical** (scan many rows, aggregate, `GROUP BY`). Stay on a SQL database. Two good options:

- **Turso — recommended.** Hosted libSQL, effectively SQLite-as-a-service. Same SQL dialect, same schema, same queries as Phase 1; migration is roughly "swap the DB client, point at a connection URL." Edge-replicated, pairs cleanly with Vercel, generous free tier. The Phase 1 → Phase 2 migration is near-trivial.
- **Neon.** Serverless Postgres (also what Vercel Postgres runs on). More standard, scales further, richer SQL (window functions, CTEs). Migration cost is a small SQLite → Postgres dialect pass — mostly type names, autoincrement, and upsert (`ON CONFLICT`) syntax.

Pick Turso for the cheapest migration; pick Neon to be on Postgres long-term.

### Why not Firestore / a document store

Firestore (and document stores generally) are the wrong fit here, for concrete reasons:

- **No joins.** Every backtest query joins `trades` to `markets` and `wallets`. In Firestore you denormalize aggressively or do N+1 reads.
- **No analytical aggregation.** The backtester needs `GROUP BY wallet`, `GROUP BY event category`, time-windowed scans, P&L roll-ups. Firestore aggregation is limited to count/sum/average on simple queries — no arbitrary `GROUP BY`, no window functions.
- **Per-read billing on a scan-heavy workload.** A single backtest scans hundreds of thousands of trade rows. In Firestore that is hundreds of thousands of *billed document reads* per run — wrong cost model and slow.
- **Migration cost.** Phase 1 SQLite → Turso/Neon is a near-trivial data-layer swap. SQLite → Firestore is a full rewrite of the data layer and the backtester's query model.

Firebase as a platform is not all-or-nothing: if Phase 2 wants push notifications, **Firebase Cloud Messaging is a fine choice for alert *delivery*** — that is orthogonal to the database. Just do not use Firestore as the database.

## Open questions / TODOs

- **Source of historical price data** — derive from trades (default) or also fetch `/prices-history` and use whichever is more conservative? Decide after first backtest run; the answer probably differs for thin vs thick markets.
- **Wallet behavior drift** — a wallet that was smart-money in 2024 and turned MM in 2025 is currently classified on rolling 30 days, which is fine, but the *historical* leaderboard snapshots don't carry classification. May need per-snapshot classification cached.
- **Multi-outcome markets** — rare on Polymarket but exist (e.g., "how many rate cuts in 2025"). Schema supports via `outcome_idx`; backtester math needs explicit verification on at least one such market before we trust those signals.
- **Initial historical backfill** — leaderboard snapshots only exist going forward. For walk-forward eval over the prior 18 months we either (a) live without leaderboard snapshots before today and reconstruct them from `trades` data by computing rolling P&L per wallet, or (b) accept that the eval window starts the day we begin collecting. (a) is correct but more work; prefer (a) and implement as `scripts/backfill-leaderboard.ts`.
