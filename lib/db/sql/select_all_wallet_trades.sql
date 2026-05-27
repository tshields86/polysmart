-- Every trade, grouped (by ORDER) per wallet for in-memory position
-- reconstruction (backfill) and signal/pricing assembly (backtest engine).
SELECT proxy_wallet, transaction_hash, condition_id, asset, side, size, usdc_size,
       price, timestamp, outcome_idx
FROM trades
ORDER BY proxy_wallet, timestamp ASC;
