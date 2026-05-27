-- Resolved markets only. Backfill filters these by end_date_ts < T per snapshot
-- so resolutions never leak future information into a historical ranking.
SELECT condition_id, resolved, end_date_ts, resolved_outcome_idx, resolved_outcome_price
FROM markets
WHERE resolved = 1;
