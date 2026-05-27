INSERT INTO simulated_trades
  (backtest_run_id, source_tx_hash, source_wallet, condition_id, asset, side,
   signal_ts, fill_ts, signal_price, fill_price, size_usd, size_shares,
   exit_price, pnl_usd, resolved)
VALUES
  (@backtest_run_id, @source_tx_hash, @source_wallet, @condition_id, @asset, @side,
   @signal_ts, @fill_ts, @signal_price, @fill_price, @size_usd, @size_shares,
   @exit_price, @pnl_usd, @resolved);
