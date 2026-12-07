-- Owner-controlled cancellation for generated raffle batches.
-- Preserve completed results by default; only owner cancellation of a linked
-- automatically generated event may void a completed result. Existing refund
-- trigger event_cancel_refund returns each purchase exactly once and keeps the
-- original purchase/ticket/ledger history.
ALTER TABLE event_automation_runs ADD COLUMN cancelled_at INTEGER;
--> statement-breakpoint
ALTER TABLE event_automation_runs ADD COLUMN cancelled_jobs INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE event_automation_jobs ADD COLUMN cancelled_at INTEGER;
--> statement-breakpoint
ALTER TABLE event_automation_jobs ADD COLUMN cancel_reason TEXT;
--> statement-breakpoint
CREATE INDEX event_automation_jobs_event_id ON event_automation_jobs(event_id);
--> statement-breakpoint
DROP TRIGGER event_protect_result;
--> statement-breakpoint
CREATE TRIGGER event_protect_result
BEFORE UPDATE OF id,title,subtitle,region,city,image_key,total_tickets,sold_tickets,
  ticket_price,status,starts_at,created_at,winner_ticket,winner_user_id,drawn_at,
  is_demo,prize_type,prize_name,image_id ON events
WHEN OLD.status IN ('completed','cancelled')
  AND NOT (
    OLD.status='completed'
    AND NEW.status='cancelled'
    AND OLD.id LIKE 'auto-%'
    AND EXISTS (
      SELECT 1 FROM event_automation_jobs j
      WHERE j.event_id=OLD.id AND j.status='created'
    )
  )
BEGIN
  SELECT RAISE(ABORT,'EVENT_IMMUTABLE');
END;
