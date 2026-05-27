-- 001_init — initial schema. Mirrors TECHNICAL_SPEC §Data model.
-- All timestamps are Unix SECONDS (integer). All USD amounts are REAL.
-- The _migrations bookkeeping table is created by the runner, not here.

-- wallets: every wallet we've seen, plus its current classification.
CREATE TABLE wallets (
  proxy_wallet          TEXT PRIMARY KEY,            -- 0x-prefixed, lowercase
  pseudonym             TEXT,
  display_name          TEXT,
  first_seen_ts         INTEGER,                     -- earliest known trade ts
  last_synced_ts        INTEGER,                     -- last trade ts pulled
  classification        TEXT NOT NULL DEFAULT 'unknown',
                                                     -- smart_money | market_maker
                                                     -- | arbitrageur | excluded | unknown
  classification_reason TEXT,                        -- which rule flagged it
  classified_at_ts      INTEGER                      -- when classifier last ran
);

-- leaderboard_snapshots: daily capture so walk-forward can ask
-- "who led as of date T?" without leaking future information.
CREATE TABLE leaderboard_snapshots (
  snapshot_date TEXT    NOT NULL,                    -- YYYY-MM-DD UTC
  "window"      TEXT    NOT NULL,                    -- 1d | 7d | 30d | all
  sort_by       TEXT    NOT NULL,                    -- profit | volume
  rank          INTEGER NOT NULL,                    -- 1-based
  proxy_wallet  TEXT    NOT NULL,
  profit_usd    REAL,
  volume_usd    REAL,
  PRIMARY KEY (snapshot_date, "window", sort_by, rank)
);

-- markets: cached metadata. Resolved markets are never re-fetched (gotcha #5).
CREATE TABLE markets (
  condition_id           TEXT PRIMARY KEY,           -- 0x + 64 hex, canonical key
  slug                   TEXT,
  question               TEXT,
  event_slug             TEXT,
  end_date_ts            INTEGER,
  closed                 INTEGER NOT NULL DEFAULT 0, -- 0/1
  resolved               INTEGER NOT NULL DEFAULT 0, -- 0/1
  resolved_outcome_idx   INTEGER,                    -- null if unresolved
  resolved_outcome_price REAL,                       -- typically 0.0 or 1.0
  outcome_tokens_json    TEXT,                       -- JSON array of {asset, outcome}
  last_synced_ts         INTEGER
);

CREATE INDEX idx_markets_closed_resolved ON markets (closed, resolved);

-- trades: the atomic unit. One row per on-chain trade by a tracked wallet.
CREATE TABLE trades (
  transaction_hash TEXT    NOT NULL,
  proxy_wallet     TEXT    NOT NULL,
  timestamp        INTEGER NOT NULL,                 -- Unix seconds
  condition_id     TEXT    NOT NULL,
  asset            TEXT    NOT NULL,                 -- outcome token id, ALWAYS string
  outcome_idx      INTEGER,
  side             TEXT    NOT NULL,                 -- BUY | SELL
  size             REAL,                             -- token count
  usdc_size        REAL,                             -- cash size in USDC
  price            REAL,
  PRIMARY KEY (transaction_hash, asset)
);

CREATE INDEX idx_trades_wallet_ts    ON trades (proxy_wallet, timestamp);
CREATE INDEX idx_trades_condition_ts ON trades (condition_id, timestamp);

-- backtest_runs: one row per backtest invocation (incl. each sensitivity cell).
CREATE TABLE backtest_runs (
  id                         INTEGER PRIMARY KEY,
  created_at_ts              INTEGER NOT NULL,
  params_json                TEXT    NOT NULL,       -- full config snapshot
  eval_start_ts              INTEGER,
  eval_end_ts                INTEGER,
  n_signals                  INTEGER,
  n_resolved                 INTEGER,
  total_pnl_usd              REAL,
  total_capital_deployed_usd REAL,
  roi_pct                    REAL,                   -- total_pnl / total_capital
  sharpe                     REAL,
  max_dd_pct                 REAL,
  win_rate                   REAL                    -- resolved-only
);

-- simulated_trades: output of the backtester. One row per copied trade.
CREATE TABLE simulated_trades (
  backtest_run_id INTEGER NOT NULL REFERENCES backtest_runs(id) ON DELETE CASCADE,
  source_tx_hash  TEXT,                              -- the trade we copied
  source_wallet   TEXT,
  condition_id    TEXT,
  asset           TEXT,
  side            TEXT,
  signal_ts       INTEGER,                           -- original trade ts
  fill_ts         INTEGER,                           -- signal_ts + lag
  signal_price    REAL,                              -- price on the original trade
  fill_price      REAL,                              -- price after lag + slippage
  size_usd        REAL,                              -- our position size (config)
  size_shares     REAL,                              -- size_usd / fill_price
  exit_price      REAL,                              -- resolution price, or last mid
  pnl_usd         REAL,
  resolved        INTEGER NOT NULL DEFAULT 0         -- 0/1
);

CREATE INDEX idx_simulated_run_fill ON simulated_trades (backtest_run_id, fill_ts);
