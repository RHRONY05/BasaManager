-- Fix: marking an org-scoped notification as read failed with 42501 (500 INTERNAL).
-- The notifications API runs with no org context (app.org_id empty: the list/mark-read/mark-all-read
-- endpoints are per user, across orgs), but own_rows' WITH CHECK demanded org_id IS NULL OR
-- org_id = app.org_id, so every UPDATE of a row that carries an org_id (all bill/payment/notice/
-- maintenance notifications) was rejected.
-- Keep own_rows as "your rows only" for every command, and move the "an insert cannot tag another org"
-- rule to a RESTRICTIVE INSERT-only policy (AND-ed with own_rows), so the protection stays where it matters.
DROP POLICY own_rows ON notifications;

CREATE POLICY own_rows ON notifications
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);

CREATE POLICY insert_own_org ON notifications AS RESTRICTIVE FOR INSERT
  WITH CHECK (org_id IS NULL OR org_id = nullif(current_setting('app.org_id', true), '')::uuid);
