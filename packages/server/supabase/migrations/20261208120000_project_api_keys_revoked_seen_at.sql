-- ============================================================================
-- A revoked key an app still sends (UW-KEY, 2026-12-06)
-- ============================================================================
-- After an owner replaced an app's SDK key, the live page kept sending the old
-- one: every report got 401 INVALID_API_KEY, and the console read "API key has
-- never been used" because the new key had not checked in yet.
--
-- apiKeyAuth (_shared/auth.ts, _shared/revoked-key.ts) now stamps this column
-- on the revoked row when it rejects that key, at most once per key per 5
-- minutes per isolate. Home and the setup checklist read it and say "A revoked
-- key is still in use". Additive and nullable; no backfill, no index (reads
-- filter by project_id, which is already indexed).
--
-- Rollback: alter table public.project_api_keys drop column if exists revoked_seen_at;
-- ============================================================================

alter table public.project_api_keys
  add column if not exists revoked_seen_at timestamptz;

comment on column public.project_api_keys.revoked_seen_at is
  'Last time an app sent this key after it was revoked (stamped by apiKeyAuth, throttled). NULL = never seen after revoke.';
