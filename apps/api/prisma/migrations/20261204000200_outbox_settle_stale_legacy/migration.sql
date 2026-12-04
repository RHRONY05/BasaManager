-- Settle stale pre-V11 pending outbox rows older than 24 hours on the first V11 deploy so the
-- background worker does not replay weeks-old bill, late-fee, or payment backlog emails/pushes.
UPDATE outbox
SET
  status = 'done'::outbox_status,
  locked_at = NULL,
  updated_at = now()
WHERE
  status = 'pending'::outbox_status
  AND created_at < now() - interval '24 hours';
