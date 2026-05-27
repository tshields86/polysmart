-- The leaderboard ranking as of date @date: the most recent snapshot on or
-- before that date for the given window/sort. Lets the walk-forward loop ask
-- "who led as of T?" without requiring a snapshot on exactly that day.
SELECT proxy_wallet, rank
FROM leaderboard_snapshots
WHERE "window" = @window
  AND sort_by = @sort_by
  AND snapshot_date = (
    SELECT MAX(snapshot_date)
    FROM leaderboard_snapshots
    WHERE "window" = @window AND sort_by = @sort_by AND snapshot_date <= @date
  )
ORDER BY rank ASC;
