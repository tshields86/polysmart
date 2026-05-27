# Runbook — running the Polysmart pipeline

Polysmart is local-only and read-only. Every data source is a public Polymarket
REST endpoint; no API keys, no wallet, no signing. Everything writes to one
SQLite file (`data/polysmart.db`).

## 0. One-time setup

```bash
npm install
cp .env.example .env    # optional — defaults work (DB_PATH=data/polysmart.db)
npm run db:migrate      # create the schema (migrations 001 + 002)
```

## 1. Sync data (order matters)

```bash
# (a) today's leaderboard → registers wallets + stores live snapshots
npm run sync:leaderboard

# (b) each wallet's full trade history   ← the slow/expensive step (see warning)
npm run sync:wallets -- --limit 20       # omit --limit to sync ALL wallets

# (c) cache metadata + resolution for every market those trades touched
npm run sync:markets

# (d) (re)classify everyone now that resolutions are loaded
npm run classify:all

# (optional) big-trade context; also widens the wallet universe a little
npm run sync:trades
```

**Why this order:** `sync:wallets` needs the wallets from (a); the classifier
and backtester need market resolutions from (c); so `classify:all` after (c) is
what produces accurate `smart_money` labels.

> ⚠️ **`sync:wallets` is the heavy step.** Without `--limit` it pulls the entire
> trade history of *every* leaderboard wallet (up to ~500, some with tens of
> thousands of trades) at 25 req/s. Use `--limit N` for a quick run; it
> processes never-synced wallets first. Re-running is incremental and idempotent
> (it resumes from each wallet's sync cursor).
>
> **Bot filtering (two layers).** Before a wallet's first full pull, one page of
> recent activity reveals its trading rate; obvious high-frequency bots (>500
> trades/day by default) are marked `excluded` and skipped. A wallet whose
> *recent* activity looks calm but has a dense historical backlog slips that
> check — so a **running-rate backstop aborts the pull mid-stream** once the rate
> over everything pulled so far is clearly bot-level, discards the partial pull,
> and excludes it. Either way the wallet won't be re-attempted. Tune with
> `--prescreen-rate N`, or disable both with `--no-prescreen`.

## 2. Reconstruct history, then backtest

```bash
# Reconstruct historical leaderboards from synced trades (as-of-T, no future leak)
npm run backfill:leaderboard -- --from 2024-06-01 --to 2026-05-01

# A single backtest
npm run backtest -- --from 2024-06-01 --to 2026-05-01 --lag 15 --size 1000

# The full 108-cell robustness sweep — the real verdict
npm run backtest:sensitivity -- --from 2024-06-01 --to 2026-05-01
```

Use the **same `--from`/`--to`** for backfill and backtest. The engine reads the
nearest-prior leaderboard snapshot for each rebalance date, so backfill should
at least span the eval window.

### `backtest` flags

| flag | meaning | default |
|---|---|---|
| `--from` / `--to` | eval window (YYYY-MM-DD), required | — |
| `--lag` | fill lag in **minutes** | 15 |
| `--size` | position size in **USD** | 1000 |
| `--watchlist` | top-N wallets after filtering | 100 |
| `--rebalance-days` | rebalance period | 7 |
| `--window` | leaderboard window | 30d |
| `--mm-filter` | `strict` \| `loose` \| `off` | strict |
| `--source-exit` | exit when the source wallet exits | off |

`backtest` prints ROI / Sharpe / max-drawdown / win-rate, top wallet
contributors, and a category breakdown. `backtest:sensitivity` prints a
per-dimension HOLDS/fails table and the **"buckets held: X/4 → ROBUST / NOT
robust"** verdict (the TASK.md decision criterion).

## 3. Debugging

```bash
npm run stats                        # DB snapshot: trade span, classifications, markets, snapshots
npm run inspect:wallet -- 0xWALLET   # classification, position stats, recent trades
npm run db:reset -- --force          # wipe and rebuild the DB (destructive)
```

## How to read the results (honesty caveats)

These are baked into the report footers; they bound how strong a "yes" the
numbers can support:

- **Universe selection bias.** Reconstructed historical leaderboards only rank
  wallets we've synced — i.e. wallets prominent *today*. The ranking at each
  date is leak-free, but the candidate pool is selected on present-day success.
- **Reconstructed profit is realized-only**, diverging from Polymarket's live
  realized+unrealized leaderboard metric. Snapshot rows are tagged
  `source = 'reconstructed'` vs `'live'`.
- **Robustness is necessary, not sufficient.** Passing ≥3/4 sensitivity buckets
  doesn't override the universe bias above.
- **Category breakdown is a keyword heuristic** (no stored category), so treat
  it as approximate; the by-wallet breakdown is the firmer concentration check.

## Not built (Phase 1 scope)

- **Dashboard** (`npm run dev`) — serves only a placeholder page. The CLI report
  is the deliverable. The Next.js routes were deferred as explicitly droppable.
