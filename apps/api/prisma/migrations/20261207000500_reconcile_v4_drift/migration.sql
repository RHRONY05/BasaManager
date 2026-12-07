-- Reconcile pre-#9 V4 schema drift without a reset.
--
-- PR #9 (commit 96d66f3) edited the already-applied migration 20261108000100_tables in place. Databases
-- migrated before #9 (staging, possibly prod) kept the old shape, and Prisma never re-runs an applied
-- migration, so they silently differ from a fresh database:
--   * caretaker_buildings / lease_tenants primary keys without org_id;
--   * unique keys on (unit_id, period_month), (building_id, label), ... instead of org_id-first ones, so
--     `ON CONFLICT (org_id, unit_id, period_month)` fails with 42P10 (staging db:seed);
--   * partial uniques leases_one_live_per_unit, lease_tenants_one_primary, bill_lines_one_late_fee
--     without org_id;
--   * extra *_org_id_idx indexes and receipts_payment_id_key (covered by the org_id-first keys);
--   * 33 composite (org_id, x_id) foreign keys with ON UPDATE CASCADE instead of NO ACTION.
--
-- This migration brings an old-shape database to exactly the current shape and is a strict no-op on a
-- database that already has it (every step checks the catalog first). Expand-only in effect: every new
-- key is a superset of the old one (org_id added), so existing rows always satisfy it; new uniques are
-- created before the old ones are dropped. Tables are not recreated, so grants and RLS are untouched.
-- Never edit an applied migration again: add a new one (03-DATABASE.md "Migrations").

-- Fail fast instead of queueing behind live traffic: every ALTER here takes an ACCESS EXCLUSIVE lock.
-- Session-level SET (Prisma does not document running a migration inside one transaction, so SET LOCAL
-- might do nothing); RESET at the end puts the connection back to the server default.
SET lock_timeout = '10s';

-- 1. Primary keys gain org_id. Nothing references these two junction tables, so the PK can be swapped.
DO $$
DECLARE
  r record;
  cur text;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('caretaker_buildings', 'caretaker_buildings_pkey', 'PRIMARY KEY (org_id, membership_id, building_id)'),
      ('lease_tenants',       'lease_tenants_pkey',       'PRIMARY KEY (org_id, lease_id, membership_id)')
    ) AS t(tbl, con, def)
  LOOP
    SELECT pg_get_constraintdef(c.oid) INTO cur
      FROM pg_constraint c
     WHERE c.conrelid = format('public.%I', r.tbl)::regclass AND c.conname = r.con;
    IF cur IS DISTINCT FROM r.def THEN
      RAISE NOTICE 'reconcile: rebuilding %.%', r.tbl, r.con;
      EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT IF EXISTS %I', r.tbl, r.con);
      EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I %s', r.tbl, r.con, r.def);
    END IF;
  END LOOP;
END
$$;

-- 2. org_id-first unique keys (new names), created before the old ones are dropped.
CREATE UNIQUE INDEX IF NOT EXISTS "units_org_id_building_id_label_key" ON "units"("org_id", "building_id", "label");
CREATE UNIQUE INDEX IF NOT EXISTS "unit_charges_org_id_unit_id_name_key" ON "unit_charges"("org_id", "unit_id", "name");
CREATE UNIQUE INDEX IF NOT EXISTS "lease_charges_org_id_lease_id_name_key" ON "lease_charges"("org_id", "lease_id", "name");
CREATE UNIQUE INDEX IF NOT EXISTS "meter_readings_org_id_unit_id_period_month_key" ON "meter_readings"("org_id", "unit_id", "period_month");
CREATE UNIQUE INDEX IF NOT EXISTS "bills_org_id_lease_id_period_month_key" ON "bills"("org_id", "lease_id", "period_month");

-- 3. Partial uniques keep their names but gain org_id: rebuild only when the definition differs.
DO $$
DECLARE
  r record;
  cur text;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('leases_one_live_per_unit',
       'CREATE UNIQUE INDEX leases_one_live_per_unit ON leases USING btree (org_id, unit_id) WHERE (status = ANY (ARRAY[''pending''::lease_status, ''active''::lease_status, ''notice''::lease_status]))'),
      ('lease_tenants_one_primary',
       'CREATE UNIQUE INDEX lease_tenants_one_primary ON lease_tenants USING btree (org_id, lease_id) WHERE is_primary'),
      ('bill_lines_one_late_fee',
       'CREATE UNIQUE INDEX bill_lines_one_late_fee ON bill_lines USING btree (org_id, bill_id) WHERE (kind = ''late_fee''::bill_line_kind)')
    ) AS t(idx, def)
  LOOP
    -- Compare without schema qualification (pg_get_indexdef qualifies per search_path).
    SELECT regexp_replace(pg_get_indexdef(i.indexrelid), '\mpublic\.', '', 'g') INTO cur
      FROM pg_index i
     WHERE i.indexrelid = to_regclass(format('public.%I', r.idx));
    IF cur IS DISTINCT FROM r.def THEN
      RAISE NOTICE 'reconcile: rebuilding index %', r.idx;
      EXECUTE format('DROP INDEX IF EXISTS public.%I', r.idx);
      EXECUTE replace(replace(r.def, ' ON ', ' ON public.'), '::', '::public.');
    END IF;
  END LOOP;
END
$$;

-- 4. Old keys and indexes that #9 removed (each is covered by an org_id-first key above or by
--    receipts_org_id_payment_id_key).
DROP INDEX IF EXISTS "units_building_id_label_key";
DROP INDEX IF EXISTS "unit_charges_unit_id_name_key";
DROP INDEX IF EXISTS "lease_charges_lease_id_name_key";
DROP INDEX IF EXISTS "meter_readings_unit_id_period_month_key";
DROP INDEX IF EXISTS "bills_lease_id_period_month_key";
DROP INDEX IF EXISTS "receipts_payment_id_key";
DROP INDEX IF EXISTS "caretaker_buildings_org_id_idx";
DROP INDEX IF EXISTS "units_org_id_idx";
DROP INDEX IF EXISTS "unit_charges_org_id_idx";
DROP INDEX IF EXISTS "lease_tenants_org_id_idx";
DROP INDEX IF EXISTS "lease_charges_org_id_idx";
DROP INDEX IF EXISTS "meter_readings_org_id_idx";
DROP INDEX IF EXISTS "bill_lines_org_id_idx";

-- 5. Composite foreign keys: ON UPDATE CASCADE -> NO ACTION. Postgres cannot ALTER a FK's actions, so a
--    differing FK is dropped and re-added (it references the parent's unchanged (org_id, id) key, and
--    existing rows already satisfy it).
DO $$
DECLARE
  r record;
  cur text;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('bill_lines', 'bill_lines_org_id_bill_id_fkey', 'FOREIGN KEY (org_id, bill_id) REFERENCES bills(org_id, id) ON DELETE RESTRICT'),
      ('bills', 'bills_org_id_lease_id_fkey', 'FOREIGN KEY (org_id, lease_id) REFERENCES leases(org_id, id) ON DELETE RESTRICT'),
      ('caretaker_buildings', 'caretaker_buildings_org_id_building_id_fkey', 'FOREIGN KEY (org_id, building_id) REFERENCES buildings(org_id, id) ON DELETE CASCADE'),
      ('caretaker_buildings', 'caretaker_buildings_org_id_membership_id_fkey', 'FOREIGN KEY (org_id, membership_id) REFERENCES memberships(org_id, id) ON DELETE CASCADE'),
      ('credit_entries', 'credit_entries_org_id_bill_id_fkey', 'FOREIGN KEY (org_id, bill_id) REFERENCES bills(org_id, id) ON DELETE RESTRICT'),
      ('credit_entries', 'credit_entries_org_id_lease_id_fkey', 'FOREIGN KEY (org_id, lease_id) REFERENCES leases(org_id, id) ON DELETE RESTRICT'),
      ('credit_entries', 'credit_entries_org_id_payment_id_fkey', 'FOREIGN KEY (org_id, payment_id) REFERENCES payments(org_id, id) ON DELETE RESTRICT'),
      ('deposit_entries', 'deposit_entries_org_id_lease_id_fkey', 'FOREIGN KEY (org_id, lease_id) REFERENCES leases(org_id, id) ON DELETE RESTRICT'),
      ('documents', 'documents_org_id_file_id_fkey', 'FOREIGN KEY (org_id, file_id) REFERENCES files(org_id, id) ON DELETE RESTRICT'),
      ('documents', 'documents_org_id_lease_id_fkey', 'FOREIGN KEY (org_id, lease_id) REFERENCES leases(org_id, id) ON DELETE RESTRICT'),
      ('invitations', 'invitations_org_id_lease_id_fkey', 'FOREIGN KEY (org_id, lease_id) REFERENCES leases(org_id, id) ON DELETE RESTRICT'),
      ('lease_charges', 'lease_charges_org_id_lease_id_fkey', 'FOREIGN KEY (org_id, lease_id) REFERENCES leases(org_id, id) ON DELETE CASCADE'),
      ('lease_tenants', 'lease_tenants_org_id_lease_id_fkey', 'FOREIGN KEY (org_id, lease_id) REFERENCES leases(org_id, id) ON DELETE CASCADE'),
      ('lease_tenants', 'lease_tenants_org_id_membership_id_fkey', 'FOREIGN KEY (org_id, membership_id) REFERENCES memberships(org_id, id) ON DELETE RESTRICT'),
      ('leases', 'leases_org_id_unit_id_fkey', 'FOREIGN KEY (org_id, unit_id) REFERENCES units(org_id, id) ON DELETE RESTRICT'),
      ('maintenance_events', 'maintenance_events_org_id_file_id_fkey', 'FOREIGN KEY (org_id, file_id) REFERENCES files(org_id, id) ON DELETE RESTRICT'),
      ('maintenance_events', 'maintenance_events_org_id_request_id_fkey', 'FOREIGN KEY (org_id, request_id) REFERENCES maintenance_requests(org_id, id) ON DELETE RESTRICT'),
      ('maintenance_requests', 'maintenance_requests_org_id_assigned_to_fkey', 'FOREIGN KEY (org_id, assigned_to) REFERENCES memberships(org_id, id) ON DELETE RESTRICT'),
      ('maintenance_requests', 'maintenance_requests_org_id_building_id_fkey', 'FOREIGN KEY (org_id, building_id) REFERENCES buildings(org_id, id) ON DELETE RESTRICT'),
      ('maintenance_requests', 'maintenance_requests_org_id_lease_id_fkey', 'FOREIGN KEY (org_id, lease_id) REFERENCES leases(org_id, id) ON DELETE RESTRICT'),
      ('maintenance_requests', 'maintenance_requests_org_id_unit_id_fkey', 'FOREIGN KEY (org_id, unit_id) REFERENCES units(org_id, id) ON DELETE RESTRICT'),
      ('meter_readings', 'meter_readings_org_id_unit_id_fkey', 'FOREIGN KEY (org_id, unit_id) REFERENCES units(org_id, id) ON DELETE RESTRICT'),
      ('notices', 'notices_org_id_building_id_fkey', 'FOREIGN KEY (org_id, building_id) REFERENCES buildings(org_id, id) ON DELETE RESTRICT'),
      ('payment_allocations', 'payment_allocations_org_id_bill_id_fkey', 'FOREIGN KEY (org_id, bill_id) REFERENCES bills(org_id, id) ON DELETE RESTRICT'),
      ('payment_allocations', 'payment_allocations_org_id_payment_id_fkey', 'FOREIGN KEY (org_id, payment_id) REFERENCES payments(org_id, id) ON DELETE RESTRICT'),
      ('payment_intents', 'payment_intents_org_id_lease_id_fkey', 'FOREIGN KEY (org_id, lease_id) REFERENCES leases(org_id, id) ON DELETE RESTRICT'),
      ('payment_intents', 'payment_intents_org_id_payment_id_fkey', 'FOREIGN KEY (org_id, payment_id) REFERENCES payments(org_id, id) ON DELETE RESTRICT'),
      ('payments', 'payments_org_id_lease_id_fkey', 'FOREIGN KEY (org_id, lease_id) REFERENCES leases(org_id, id) ON DELETE RESTRICT'),
      ('payments', 'payments_org_id_proof_file_id_fkey', 'FOREIGN KEY (org_id, proof_file_id) REFERENCES files(org_id, id) ON DELETE RESTRICT'),
      ('receipts', 'receipts_org_id_file_id_fkey', 'FOREIGN KEY (org_id, file_id) REFERENCES files(org_id, id) ON DELETE RESTRICT'),
      ('receipts', 'receipts_org_id_payment_id_fkey', 'FOREIGN KEY (org_id, payment_id) REFERENCES payments(org_id, id) ON DELETE RESTRICT'),
      ('unit_charges', 'unit_charges_org_id_unit_id_fkey', 'FOREIGN KEY (org_id, unit_id) REFERENCES units(org_id, id) ON DELETE CASCADE'),
      ('units', 'units_org_id_building_id_fkey', 'FOREIGN KEY (org_id, building_id) REFERENCES buildings(org_id, id) ON DELETE RESTRICT')
    ) AS t(tbl, con, def)
  LOOP
    -- Compare without schema qualification (pg_get_constraintdef qualifies per search_path).
    SELECT regexp_replace(pg_get_constraintdef(c.oid), '\mpublic\.', '', 'g') INTO cur
      FROM pg_constraint c
     WHERE c.conrelid = format('public.%I', r.tbl)::regclass AND c.conname = r.con;
    IF cur IS DISTINCT FROM r.def THEN
      RAISE NOTICE 'reconcile: rebuilding %.%', r.tbl, r.con;
      EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT IF EXISTS %I', r.tbl, r.con);
      EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I %s', r.tbl, r.con,
                     replace(r.def, 'REFERENCES ', 'REFERENCES public.'));
    END IF;
  END LOOP;
END
$$;

RESET lock_timeout;
