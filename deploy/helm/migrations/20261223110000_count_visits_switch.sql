-- 20261223110000_count_visits_switch
--
-- project_settings.visits_enabled: may the server keep visits for this app?
-- Default true, so nothing changes for an app that exists today.
--
-- false: POST /v1/sdk/session, /v1/sdk/events and /v1/sdk/discovery answer 200
-- and store nothing: no visit, page view, product event, sign-in or found page
-- (functions/_shared/count-visits.ts). Reports and rewards are not affected.
-- product_events_enabled stays the narrower switch for product events alone.
--
-- Additive and idempotent. A constant default does not rewrite the table.
-- Rows already stored are not touched. Rollback:
--   alter table public.project_settings drop column if exists visits_enabled;

alter table public.project_settings
  add column if not exists visits_enabled boolean not null default true;

comment on column public.project_settings.visits_enabled is
  'Count visits. false = the SDK routes for visits, product events and page discovery store nothing for this app.';

notify pgrst, 'reload schema';
