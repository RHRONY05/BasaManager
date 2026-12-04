-- Mark pre-cutover pending auth outbox rows as done so enabling the background worker does
-- not re-send emails that were already dispatched synchronously by deliverOutboxNow.
UPDATE outbox
SET
  status = 'done'::outbox_status,
  locked_at = NULL,
  updated_at = now()
WHERE
  status = 'pending'::outbox_status
  AND type IN ('user.verify_email', 'user.password_reset', 'user.security_alert', 'invite.sent')
  AND created_at <= now();
