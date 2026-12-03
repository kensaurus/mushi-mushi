-- ============================================================================
-- 20261202310100_llm_total_input_tokens
--
-- ADDITIVE. Safe to apply before or after the functions that write
-- llm_invocations: nothing reads the new column yet, and it is computed by
-- Postgres from columns every writer already sets.
--
-- Providers count prompt tokens two ways:
--   - Anthropic (a bare `claude-*` model id): input_tokens is only the
--     uncached tail; cache reads and writes are reported beside it.
--   - OpenAI and OpenRouter (anything else, and any id with a vendor prefix,
--     `anthropic/claude-*` included): input_tokens already includes the
--     cached tokens.
-- So summing input_tokens across providers compares two different things.
-- total_input_tokens is every prompt token the call sent, the same meaning on
-- every row. The rule is normalizeTokenUsage in
-- functions/_shared/llm-cost.ts, with the provider from providerForModel; a
-- runtime test checks that the two agree.
--
-- The table is small (about 25k rows), so the stored column's one-time
-- rewrite is brief. bigint, so three integer counts can never overflow it.
-- ============================================================================

ALTER TABLE public.llm_invocations
  ADD COLUMN IF NOT EXISTS total_input_tokens bigint
  GENERATED ALWAYS AS (
    CASE
      WHEN input_tokens IS NULL
        AND cache_read_input_tokens IS NULL
        AND cache_creation_input_tokens IS NULL
        THEN NULL
      WHEN strpos(lower(btrim(coalesce(used_model, ''))), '/') = 0
        AND lower(btrim(coalesce(used_model, ''))) LIKE 'claude-%'
        THEN greatest(coalesce(input_tokens, 0), 0)::bigint
           + greatest(coalesce(cache_read_input_tokens, 0), 0)::bigint
           + greatest(coalesce(cache_creation_input_tokens, 0), 0)::bigint
      ELSE greatest(coalesce(input_tokens, 0), 0)::bigint
    END
  ) STORED;

COMMENT ON COLUMN public.llm_invocations.total_input_tokens IS
  'Every prompt token the call sent, the same meaning on every provider: Anthropic input + cache read + cache write; OpenAI and OpenRouter input (which already holds the cached tokens).';

COMMENT ON COLUMN public.llm_invocations.input_tokens IS
  'Prompt tokens as the provider reported them. Anthropic: the uncached part only. OpenAI and OpenRouter: all of them, cached tokens included. Use total_input_tokens to compare or sum across providers.';

COMMENT ON COLUMN public.llm_invocations.cache_read_input_tokens IS
  'Prompt-cache hits. Anthropic: beside input_tokens (billed at about 0.1x). OpenAI and OpenRouter: the cached part of input_tokens.';

COMMENT ON COLUMN public.llm_invocations.cache_creation_input_tokens IS
  'Anthropic prompt-cache writes (billed at 1.25x for the 5-minute TTL), beside input_tokens.';
