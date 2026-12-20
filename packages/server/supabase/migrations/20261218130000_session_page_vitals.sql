-- =============================================================================
-- Migration: 20261218130000_session_page_vitals
-- Purpose:   Promise N2's page load and layout shift came only from reports, so
--            they described people already in trouble (owner's recheck,
--            2026-12-16). The web SDK now sends them for ordinary sessions, on
--            the requests that already carry the rage-tap count.
--
--   lcp_ms  when the page showed its main content (Largest Contentful Paint)
--   cls     the worst burst of layout shifts (Cumulative Layout Shift)
--   inp_ms  the slowest answer to a tap or key (Interaction to Next Paint)
--
-- Three numbers per session and nothing else (no element, address or text).
-- NULL means the session did not measure it: an SDK from before this, a browser
-- without the API, a page opened in the background, or a host with
-- capture.performance false. Promise health reads only sessions that measured
-- (_shared/app-sessions.ts readSessionVitals).
--
-- Additive and nullable: no backfill, no new grant, no new index (read through
-- end_user_sessions_project_started). POST /v1/sdk/session writes them only when
-- the SDK sends them, and retries without them while this is not applied.
-- =============================================================================

alter table public.end_user_sessions
  add column if not exists lcp_ms integer
    constraint end_user_sessions_lcp_ms_range check (lcp_ms between 0 and 600000),
  add column if not exists cls numeric(7, 3)
    constraint end_user_sessions_cls_range check (cls between 0 and 100),
  add column if not exists inp_ms integer
    constraint end_user_sessions_inp_ms_range check (inp_ms between 0 and 600000);

comment on column public.end_user_sessions.lcp_ms is
  'Largest Contentful Paint of the session''s page, ms. NULL = not measured. Written by POST /v1/sdk/session.';
comment on column public.end_user_sessions.cls is
  'Worst burst of layout shifts (CLS) on the session''s page. 0 = measured, none; NULL = not measured.';
comment on column public.end_user_sessions.inp_ms is
  'Slowest answer to a tap or key (INP) on the session''s page, ms. NULL = not measured or nobody tapped.';
