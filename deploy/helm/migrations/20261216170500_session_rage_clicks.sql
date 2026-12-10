-- =============================================================================
-- Migration: 20261216170500_session_rage_clicks
-- Purpose:   Promise N2's "Rage clicks per 1,000 sessions" had no input: the web
--            SDK's rage-click detector only opened the widget, and nothing
--            reached the server unless the person then sent a report (review r3
--            P2-1, decision D26, lead on the owner's delegation).
--
--   rage_clicks  rage clicks in the session, a count and nothing else (no
--                element, text, address or position). The SDK sends 0 on
--                session_start when it counts them, then the running total on a
--                heartbeat or session_end (POST /v1/sdk/session,
--                api/routes/sessions.ts). NULL means the session did not count
--                them (an SDK from before this, a host with
--                analytics.rageCounts: false, a capture page), so promise
--                health divides only by sessions where it is not NULL
--                (_shared/promise-health-db.ts).
--
-- Additive and nullable: no backfill, no new grant, no new index (promise
-- health reads it through end_user_sessions_project_started). The API writes it
-- only when the SDK sends it, and retries without it while this is not applied.
-- =============================================================================

alter table public.end_user_sessions
  add column if not exists rage_clicks integer
  constraint end_user_sessions_rage_clicks_range check (rage_clicks between 0 and 10000);

comment on column public.end_user_sessions.rage_clicks is
  'Rage clicks in the session (a count only). 0 = counted, none; NULL = the SDK did not count them. Written by POST /v1/sdk/session.';
