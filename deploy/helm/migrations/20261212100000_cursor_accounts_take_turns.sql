-- =============================================================================
-- Migration: 20261212100000_cursor_accounts_take_turns
-- Purpose:   Per app: the Cursor accounts (byok_keys ids) that share its fixes
--            in turns (ADR 0109, amendment 2026-12-07). Null = off, the default.
--            No foreign key: an id that no longer serves the app is ignored.
--            project_settings is service-role only (20260923000005); the route
--            PUT /v1/admin/projects/:id/cursor-turns checks who may tick a key.
-- Rollback:  alter table public.project_settings drop column cursor_turn_key_ids;
-- =============================================================================

alter table public.project_settings
  add column if not exists cursor_turn_key_ids uuid[];

comment on column public.project_settings.cursor_turn_key_ids is
  'byok_keys ids of the Cursor accounts that take turns paying for this app''s fixes. Null or empty = off.';
