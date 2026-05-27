-- Resolution state for every market the wallet has traded. Drives the
-- classifier's resolution-aware position close (avoids a dynamic IN clause).
SELECT m.condition_id, m.resolved, m.end_date_ts,
       m.resolved_outcome_idx, m.resolved_outcome_price
FROM markets m
WHERE m.condition_id IN (
  SELECT DISTINCT condition_id FROM trades WHERE proxy_wallet = @proxy_wallet
);
