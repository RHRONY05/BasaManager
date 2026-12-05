-- Admin outbox status counts view for GET /api/admin/health (`counts.outboxPending`, `counts.outboxFailed`).
-- Runs as view owner (bm_owner) so bm_app can read aggregate counts without SELECT on `outbox`,
-- gated by `app.is_admin = 'true'` just like `admin_org_overview` and `admin_health`.

CREATE VIEW admin_outbox_counts WITH (security_barrier = true) AS
SELECT c.pending, c.failed
FROM (
  SELECT
    COUNT(*) FILTER (WHERE x.status = 'pending')::bigint AS pending,
    COUNT(*) FILTER (WHERE x.status = 'failed')::bigint AS failed
  FROM outbox x
  WHERE current_setting('app.is_admin', true) = 'true'
) c
WHERE current_setting('app.is_admin', true) = 'true';

GRANT SELECT ON admin_outbox_counts TO bm_app;
REVOKE INSERT, UPDATE, DELETE ON admin_outbox_counts FROM bm_app, bm_worker;
