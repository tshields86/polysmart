-- Markets referenced by trades that we either don't have yet, or that are
-- still unresolved and stale (>24h). Resolved markets are never re-fetched
-- (gotcha #5) — they can't change.
SELECT DISTINCT t.condition_id AS condition_id
FROM trades t
LEFT JOIN markets m ON m.condition_id = t.condition_id
WHERE m.condition_id IS NULL
   OR (m.resolved = 0 AND (m.last_synced_ts IS NULL OR m.last_synced_ts < @stale_before));
