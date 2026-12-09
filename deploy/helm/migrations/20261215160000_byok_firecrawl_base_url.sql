-- A Firecrawl key may carry the address of the person's own Firecrawl server
-- (owner 2026-12-09: "let the user change or host it"). The address is kept on
-- the key's own row, so a self-hosted key is only ever sent to its server and a
-- cloud key only to the cloud (_shared/web-fetch-provider.ts checks it on save
-- and on every call: https, a public host, the default port, DNS).
--
-- Widens one check constraint: base_url was allowed for 'openai' only. No new
-- column, no data change; every existing row still passes.

ALTER TABLE public.byok_keys
  DROP CONSTRAINT IF EXISTS byok_keys_base_url_length_check;

ALTER TABLE public.byok_keys
  ADD CONSTRAINT byok_keys_base_url_length_check
  CHECK (
    base_url IS NULL
    OR (
      provider_slug IN ('openai', 'firecrawl')
      AND char_length(base_url) BETWEEN 1 AND 2048
    )
  );

COMMENT ON COLUMN public.byok_keys.base_url IS
  'Validated HTTPS endpoint: an OpenAI-compatible provider (openai), or the person''s own Firecrawl server (firecrawl). NULL uses the official API.';
