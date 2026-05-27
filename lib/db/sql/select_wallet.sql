SELECT proxy_wallet, pseudonym, display_name, first_seen_ts, last_synced_ts,
       classification, classification_reason, classified_at_ts
FROM wallets
WHERE proxy_wallet = @proxy_wallet;
