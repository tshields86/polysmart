INSERT INTO leaderboard_snapshots
  (snapshot_date, "window", sort_by, rank, proxy_wallet, profit_usd, volume_usd)
VALUES
  (@snapshot_date, @window, @sort_by, @rank, @proxy_wallet, @profit_usd, @volume_usd)
ON CONFLICT(snapshot_date, "window", sort_by, rank) DO UPDATE SET
  proxy_wallet = excluded.proxy_wallet,
  profit_usd   = excluded.profit_usd,
  volume_usd   = excluded.volume_usd;
