-- Upserts cached market metadata. Re-running refreshes resolution state for
-- markets that have since closed.
INSERT INTO markets
  (condition_id, slug, question, event_slug, end_date_ts, closed, resolved,
   resolved_outcome_idx, resolved_outcome_price, outcome_tokens_json, last_synced_ts)
VALUES
  (@condition_id, @slug, @question, @event_slug, @end_date_ts, @closed, @resolved,
   @resolved_outcome_idx, @resolved_outcome_price, @outcome_tokens_json, @last_synced_ts)
ON CONFLICT(condition_id) DO UPDATE SET
  slug                   = excluded.slug,
  question               = excluded.question,
  event_slug             = excluded.event_slug,
  end_date_ts            = excluded.end_date_ts,
  closed                 = excluded.closed,
  resolved               = excluded.resolved,
  resolved_outcome_idx   = excluded.resolved_outcome_idx,
  resolved_outcome_price = excluded.resolved_outcome_price,
  outcome_tokens_json    = excluded.outcome_tokens_json,
  last_synced_ts         = excluded.last_synced_ts;
