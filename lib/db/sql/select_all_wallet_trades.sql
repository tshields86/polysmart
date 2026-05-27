-- Every trade, grouped (by ORDER) per wallet for in-memory position
-- reconstruction during backfill.
SELECT proxy_wallet, condition_id, asset, side, size, usdc_size, price, timestamp, outcome_idx
FROM trades
ORDER BY proxy_wallet, timestamp ASC;
