-- Records a freshly-seen wallet without clobbering an existing row's
-- classification, pseudonym, or sync cursor.
INSERT INTO wallets (proxy_wallet, display_name, classification)
VALUES (@proxy_wallet, @display_name, 'unknown')
ON CONFLICT(proxy_wallet) DO NOTHING;
