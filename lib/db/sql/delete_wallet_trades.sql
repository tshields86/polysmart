-- Removes a wallet's trades (used when a pre-screened bot's partial pull is
-- discarded, so it contributes nothing to backfill/backtest).
DELETE FROM trades WHERE proxy_wallet = @proxy_wallet;
