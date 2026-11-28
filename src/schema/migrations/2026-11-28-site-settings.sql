-- ============================================================
-- Migration: site_settings key-value store (seasonal events & feature flags)
--
-- Safe, zero-downtime migration (adds a new standalone table).
-- Idempotent and safe to re-run.
--
-- Deploy runbook:
--   1. psql "$DATABASE_URL" -f src/schema/migrations/2026-11-28-site-settings.sql
--   2. Deploy the new backend (tokkiweb-backend).
--   3. Deploy the new frontend (tokkiweb-frontend).
--
-- WARNING: Run step 1 BEFORE deploying the new backend so GET/PATCH
-- /api/settings never fail with "relation tokki_shop.site_settings does not exist".
-- ============================================================

CREATE SCHEMA IF NOT EXISTS tokki_shop;

BEGIN;

CREATE TABLE IF NOT EXISTS tokki_shop.site_settings
(
    key TEXT PRIMARY KEY,
    value JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMIT;
