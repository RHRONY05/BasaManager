-- Partial unique index enforcing idempotent insertion of reminder outbox rows by dedupeKey.
CREATE UNIQUE INDEX outbox_reminder_dedupe
  ON outbox ((payload->>'dedupeKey'))
  WHERE payload ? 'dedupeKey';
