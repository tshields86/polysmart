-- schema.sql — consolidated current schema, for human reference only.
--
-- The SOURCE OF TRUTH is the numbered files in lib/db/migrations/, applied by
-- `npm run db:migrate`. This file is a convenience snapshot of the resulting
-- schema; keep it in sync when you add a migration. The runner also maintains a
-- bookkeeping table:
--
--   CREATE TABLE _migrations (
--     filename      TEXT PRIMARY KEY,
--     applied_at_ts INTEGER NOT NULL
--   );
--
-- See TECHNICAL_SPEC §Data model for column-level rationale.

CREATE TABLE wallets (
  proxy_wallet          TEXT PRIMARY KEY,
  pseudonym             TEXT,
  display_name          TEXT,
  first_seen_ts         INTEGER,
  last_synced_ts        INTEGER,
  classification        TEXT NOT NULL DEFAULT 'unknown',
  classification_reason TEXT,
  classified_at_ts      INTEGER
);

CREATE TABLE leaderboard_snapshots (
  snapshot_date TEXT    NOT NULL,
  "window"      TEXT    NOT NULL,
  sort_by       TEXT    NOT NULL,
  rank          INTEGER NOT NULL,
  proxy_wallet  TEXT    NOT NULL,
  profit_usd    REAL,
  volume_usd    REAL,
  source        TEXT    NOT NULL DEFAULT 'live', -- 'live' | 'reconstructed'
  PRIMARY KEY (snapshot_date, "window", sort_by, rank)
);

CREATE TABLE markets (
  condition_id           TEXT PRIMARY KEY,
  slug                   TEXT,
  question               TEXT,
  event_slug             TEXT,
  end_date_ts            INTEGER,
  closed                 INTEGER NOT NULL DEFAULT 0,
  resolved               INTEGER NOT NULL DEFAULT 0,
  resolved_outcome_idx   INTEGER,
  resolved_outcome_price REAL,
  outcome_tokens_json    TEXT,
  last_synced_ts         INTEGER
);

CREATE INDEX idx_markets_closed_resolved ON markets (closed, resolved);

CREATE TABLE trades (
  transaction_hash TEXT    NOT NULL,
  proxy_wallet     TEXT    NOT NULL,
  timestamp        INTEGER NOT NULL,
  condition_id     TEXT    NOT NULL,
  asset            TEXT    NOT NULL,
  outcome_idx      INTEGER,
  side             TEXT    NOT NULL,
  size             REAL,
  usdc_size        REAL,
  price            REAL,
  PRIMARY KEY (transaction_hash, asset)
);

CREATE INDEX idx_trades_wallet_ts    ON trades (proxy_wallet, timestamp);
CREATE INDEX idx_trades_condition_ts ON trades (condition_id, timestamp);

CREATE TABLE backtest_runs (
  id                         INTEGER PRIMARY KEY,
  created_at_ts              INTEGER NOT NULL,
  params_json                TEXT    NOT NULL,
  eval_start_ts              INTEGER,
  eval_end_ts                INTEGER,
  n_signals                  INTEGER,
  n_resolved                 INTEGER,
  total_pnl_usd              REAL,
  total_capital_deployed_usd REAL,
  roi_pct                    REAL,
  sharpe                     REAL,
  max_dd_pct                 REAL,
  win_rate                   REAL
);

CREATE TABLE simulated_trades (
  backtest_run_id INTEGER NOT NULL REFERENCES backtest_runs(id) ON DELETE CASCADE,
  source_tx_hash  TEXT,
  source_wallet   TEXT,
  condition_id    TEXT,
  asset           TEXT,
  side            TEXT,
  signal_ts       INTEGER,
  fill_ts         INTEGER,
  signal_price    REAL,
  fill_price      REAL,
  size_usd        REAL,
  size_shares     REAL,
  exit_price      REAL,
  pnl_usd         REAL,
  resolved        INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX idx_simulated_run_fill ON simulated_trades (backtest_run_id, fill_ts);
