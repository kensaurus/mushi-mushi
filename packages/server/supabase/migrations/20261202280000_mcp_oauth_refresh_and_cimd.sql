/*
FILE: 20261202280000_mcp_oauth_refresh_and_cimd.sql
PURPOSE: Short-lived MCP OAuth access tokens with rotating refresh tokens, and
         OAuth Client ID Metadata Documents (CIMD), for the hosted MCP
         connector (ADR 0097).

OVERVIEW:
  1. project_api_keys.expires_at: a key past this time is refused by every
     key lookup (_shared/auth.ts and the mcp function). NULL = no expiry, so
     every non-OAuth key is unchanged.
  2. An MCP OAuth connection is ONE project_api_keys row. Each refresh
     rotates that row in place (new key_hash and key_prefix, expires_at one
     hour on), so the console shows one row per connection and revoking it
     ends the connection.
  3. mcp_oauth_refresh_tokens: one row per issued refresh token, SHA-256 only.
     A token is single use (used_at). Presenting a used token again revokes
     the connection (the key row goes inactive): refresh-token reuse
     detection, OAuth 2.1 section 4.3.1.
  4. mcp_oauth_requests.refresh_token_raw: the first refresh token, kept only
     for the authorization-code redelivery grace, like access_token_raw.
  5. mcp_oauth_clients.metadata_url: a client identified by an https
     client_id URL (CIMD) gets one row keyed by that URL, so requests keep
     their uuid client_id foreign key. metadata_fetched_at drives a short
     cache; the document is fetched again after it.
  6. Existing OAuth keys (label 'mcp-oauth%', no expiry) get a hard expiry 30
     days after this migration runs. Nobody is signed out on the day; each
     editor connection needs one new login within 30 days.

SECURITY:
  RLS RESTRICTIVE deny-all on the new table; only service-role edge
  functions read or write it. No grants to anon or authenticated.
*/

ALTER TABLE public.project_api_keys
  ADD COLUMN IF NOT EXISTS expires_at timestamptz;

COMMENT ON COLUMN public.project_api_keys.expires_at IS
  'Key is refused after this time (MCP OAuth access tokens: one hour, rotated by refresh). NULL = no expiry.';

ALTER TABLE public.mcp_oauth_requests
  ADD COLUMN IF NOT EXISTS refresh_token_raw text;

COMMENT ON COLUMN public.mcp_oauth_requests.refresh_token_raw IS
  'First refresh token, returned with the access token during the code redelivery grace, then nulled';

ALTER TABLE public.mcp_oauth_clients
  ADD COLUMN IF NOT EXISTS metadata_url text,
  ADD COLUMN IF NOT EXISTS metadata_fetched_at timestamptz;

CREATE UNIQUE INDEX IF NOT EXISTS uq_mcp_oauth_clients_metadata_url
  ON public.mcp_oauth_clients (metadata_url) WHERE metadata_url IS NOT NULL;

COMMENT ON COLUMN public.mcp_oauth_clients.metadata_url IS
  'CIMD: the https client_id URL whose JSON document defines this client; NULL for RFC 7591 registrations';

CREATE TABLE IF NOT EXISTS public.mcp_oauth_refresh_tokens (
  token_hash   text        PRIMARY KEY,
  api_key_id   uuid        NOT NULL REFERENCES public.project_api_keys(id) ON DELETE CASCADE,
  client_id    uuid        NOT NULL REFERENCES public.mcp_oauth_clients(client_id) ON DELETE CASCADE,
  user_id      uuid        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  resource     text,
  expires_at   timestamptz NOT NULL,
  used_at      timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  -- Refresh grace (ADR 0097): the token issued in its place, and that pair
  -- sealed with a key derived from this token's raw value, so a client that
  -- refreshes twice within 10 seconds gets the same pair back. The sealed
  -- pair is useless without the raw token, which is never stored.
  replaced_by_hash   text,
  replacement_sealed text
);

CREATE INDEX IF NOT EXISTS idx_mcp_oauth_refresh_tokens_api_key
  ON public.mcp_oauth_refresh_tokens (api_key_id);

ALTER TABLE public.mcp_oauth_refresh_tokens ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'mcp_oauth_refresh_tokens'
      AND policyname = 'deny_all_mcp_oauth_refresh_tokens'
  ) THEN
    EXECUTE 'CREATE POLICY deny_all_mcp_oauth_refresh_tokens ON public.mcp_oauth_refresh_tokens AS RESTRICTIVE FOR ALL TO public USING (false)';
  END IF;
END $$;

REVOKE ALL ON TABLE public.mcp_oauth_refresh_tokens FROM anon, authenticated;

COMMENT ON TABLE public.mcp_oauth_refresh_tokens IS
  'Single-use MCP OAuth refresh tokens (SHA-256 only). Reuse of a used token revokes the connection key, except a repeat by the same client within 10 seconds, which gets the same replacement pair while that pair is unused.';

-- Existing never-expiring OAuth connections: one more login within 30 days.
UPDATE public.project_api_keys
SET expires_at = now() + interval '30 days'
WHERE label LIKE 'mcp-oauth%'
  AND is_active
  AND expires_at IS NULL;

-- Daily sweep: drop refresh tokens a day past expiry and raw tokens the
-- redelivery grace no longer needs.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'cron') THEN
    RAISE NOTICE 'pg_cron not installed; skipping mcp-oauth-refresh-sweep schedule';
    RETURN;
  END IF;
  PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'mcp-oauth-refresh-sweep';
  PERFORM cron.schedule(
    'mcp-oauth-refresh-sweep',
    '17 3 * * *',
    $cron$
      DELETE FROM public.mcp_oauth_refresh_tokens WHERE expires_at < now() - interval '1 day';
      UPDATE public.mcp_oauth_refresh_tokens SET replacement_sealed = NULL
      WHERE replacement_sealed IS NOT NULL AND used_at < now() - interval '1 minute';
      UPDATE public.mcp_oauth_requests
      SET refresh_token_raw = NULL, access_token_raw = NULL
      WHERE (refresh_token_raw IS NOT NULL OR access_token_raw IS NOT NULL)
        AND created_at < now() - interval '1 day';
    $cron$
  );
END $$;
