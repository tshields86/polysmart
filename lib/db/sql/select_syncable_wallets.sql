-- Wallets eligible for activity sync. Never-synced wallets first, then oldest
-- cursor first, so a capped run makes the most progress.
SELECT proxy_wallet, last_synced_ts
FROM wallets
WHERE classification != 'excluded'
ORDER BY last_synced_ts IS NOT NULL, last_synced_ts ASC;
