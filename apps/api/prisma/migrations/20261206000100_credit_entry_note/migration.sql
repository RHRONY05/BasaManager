-- V15 review 1: a short reason on lease-credit ledger rows written by the move-out settlement
-- ("deposit applied at move-out", "move-out proration", "credit refunded at move-out").
-- Expand-only: nullable, no default, existing rows keep NULL.
ALTER TABLE "credit_entries" ADD COLUMN "note" TEXT;
