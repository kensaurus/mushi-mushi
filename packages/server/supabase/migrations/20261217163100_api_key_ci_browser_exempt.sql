-- 20261217163100_api_key_ci_browser_exempt
--
-- The CI write routes (POST /v1/ingest/metrics, GET and POST /v1/sourcemaps,
-- POST /v1/ingest/radar, /v1/ingest/recipe, /v1/ingest/recipe/events) refuse a
-- key that an app or web page also uses (_shared/ci-ingest-key.ts). A key a CI
-- job still relies on may be let through for a short, recorded window while its
-- owner swaps in a key only CI holds: this column holds the end of that window.
-- Null (every key by default) means no exemption. It never covers a request a
-- browser sends. Additive.

alter table public.project_api_keys
  add column if not exists ci_browser_exempt_until timestamptz;

comment on column public.project_api_keys.ci_browser_exempt_until is
  'Until this time the CI write routes accept this key although an app or web page has used it. Null = no exemption. Set only with an audit_logs row (api_key.ci_exempted) saying why.';
