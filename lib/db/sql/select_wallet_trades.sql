SELECT condition_id, asset, side, size, usdc_size, price, timestamp, outcome_idx
FROM trades
WHERE proxy_wallet = @proxy_wallet
ORDER BY timestamp ASC;
