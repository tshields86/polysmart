-- Recomputes the sync cursor from the wallet's stored trades and refreshes
-- names from the latest activity. first_seen/last_synced are derived (not
-- trusted from the caller) so they stay correct under partial/repeated syncs.
UPDATE wallets SET
  first_seen_ts  = (SELECT MIN(timestamp) FROM trades WHERE proxy_wallet = @proxy_wallet),
  last_synced_ts = (SELECT MAX(timestamp) FROM trades WHERE proxy_wallet = @proxy_wallet),
  pseudonym      = COALESCE(@pseudonym, pseudonym),
  display_name   = COALESCE(display_name, @display_name)
WHERE proxy_wallet = @proxy_wallet;
