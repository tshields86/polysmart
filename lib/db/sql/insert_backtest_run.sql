INSERT INTO backtest_runs
  (created_at_ts, params_json, eval_start_ts, eval_end_ts, n_signals, n_resolved,
   total_pnl_usd, total_capital_deployed_usd, roi_pct, sharpe, max_dd_pct, win_rate)
VALUES
  (@created_at_ts, @params_json, @eval_start_ts, @eval_end_ts, @n_signals, @n_resolved,
   @total_pnl_usd, @total_capital_deployed_usd, @roi_pct, @sharpe, @max_dd_pct, @win_rate);
