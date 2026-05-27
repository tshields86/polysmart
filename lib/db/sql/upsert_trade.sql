-- Trades are immutable on-chain facts; a re-pull of the same (tx, asset) is a
-- no-op. This keeps every sync job idempotent.
INSERT INTO trades
  (transaction_hash, proxy_wallet, timestamp, condition_id, asset,
   outcome_idx, side, size, usdc_size, price)
VALUES
  (@transaction_hash, @proxy_wallet, @timestamp, @condition_id, @asset,
   @outcome_idx, @side, @size, @usdc_size, @price)
ON CONFLICT(transaction_hash, asset) DO NOTHING;
