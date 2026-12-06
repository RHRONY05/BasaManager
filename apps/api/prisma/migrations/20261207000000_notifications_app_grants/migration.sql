-- V16 (security review, 08 nit): the API role may only read its own notifications and mark them read.
-- Creating notifications is the worker's job (bm_worker, deliverOutbox); nothing deletes them (V15 account
-- deletion tombstones the user and leaves notifications alone). So bm_app loses INSERT and DELETE, and
-- UPDATE shrinks to the two columns mark-read / read-all write. RLS (own_rows, insert_own_org) still applies
-- on top for SELECT and UPDATE.
REVOKE INSERT, UPDATE, DELETE ON notifications FROM bm_app;
GRANT UPDATE (read_at, updated_at) ON notifications TO bm_app;
