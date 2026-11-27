-- ============================================================
-- Migration: product percentage discounts (0 = no discount, 1..99 = % off)
--
-- Safe, zero-downtime migration (Postgres 11+ adds NOT NULL columns with
-- constant defaults as metadata-only without rewriting the table).
-- Idempotent and safe to re-run.
--
-- Deploy runbook:
--   1. psql "$DATABASE_URL" -f src/schema/migrations/2026-11-27-product-discount.sql
--   2. Deploy the new backend (tokkiweb-backend).
--   3. Deploy the new frontend (tokkiweb-frontend).
--
-- WARNING: Run step 1 BEFORE deploying the new backend so SELECTs and
-- INSERTs referencing products.discount_percent never fail.
-- ============================================================

BEGIN;

ALTER TABLE tokki_shop.products
    ADD COLUMN IF NOT EXISTS discount_percent integer NOT NULL DEFAULT 0;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'products_discount_percent_check'
          AND conrelid = 'tokki_shop.products'::regclass
    ) THEN
        ALTER TABLE tokki_shop.products
            ADD CONSTRAINT products_discount_percent_check
            CHECK (discount_percent BETWEEN 0 AND 99);
    END IF;
END $$;

COMMIT;
