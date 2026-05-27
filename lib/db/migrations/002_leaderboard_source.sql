-- 002 — distinguish live leaderboard snapshots from reconstructed (backfilled)
-- ones, so the backtest report can flag which eval periods rest on weaker,
-- reconstructed data. Existing rows are live by definition.
ALTER TABLE leaderboard_snapshots ADD COLUMN source TEXT NOT NULL DEFAULT 'live';
